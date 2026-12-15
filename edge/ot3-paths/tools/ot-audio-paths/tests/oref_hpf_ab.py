"""oref: HPF-only arm + raw-repeat control, same plan/blocks, same ot-drain Gateway/send_block. Outputs under OREF only.
stages: speech (ot-drain venv), sarvam (sarvam venv), report."""
import json, os, sys, glob
sys.path.insert(0, "/home/eta/wt/ot3-paths/tools/ot-audio-paths")
import ab_harness as ab
SRC = os.path.expanduser("~/eta-data/ot-audio-paths")
OREF = os.path.join(SRC, "oref", "hpf")
plan = json.load(open(os.path.join(SRC, "v2", "plan.json")))

def speech():
    sys.path.insert(0, ab.GATE_PKG)
    import speech_gate as sg, ot_audio_paths as op
    done = {r["chunk_id"] for r in ab.jl_read(os.path.join(OREF, "speech.jsonl"))}
    for p in plan:
        if p["chunk_id"] in done: continue
        x = ab.decode_f32(os.path.join(ab.TAPES, p["path"]))
        h = op.highpass(x)
        g = sg.gate_samples(h); g2 = sg.gate_samples(x)
        for i, b in enumerate(p["blocks"]):
            ab.write_wav(os.path.join(OREF, "blocks", "%s_%d_hpf.wav" % (p["chunk_id"], i)), ab.cut_offsets(h, b["offsets"]))
        ab.jl_append(os.path.join(OREF, "speech.jsonl"), {"chunk_id": p["chunk_id"], "raw_speech_s": g2["speech_s"], "hpf_speech_s": g["speech_s"]})
        print("speech", p["chunk_id"], g2["speech_s"], g["speech_s"], flush=True)

def sarvam():
    sys.path.insert(0, ab.DRAIN)
    import ot_send
    from ot_sarvam import Gateway
    bud = ab.Budget(os.path.join(OREF, "budget.json"), cap=30.0)
    done = {(r["chunk_id"], r["block_idx"], r["variant"]) for r in ab.jl_read(os.path.join(OREF, "sarvam.jsonl")) if r.get("ok")}
    gw = Gateway(); mode = ot_send.stt_mode()
    for p in plan:
        for i, b in enumerate(p["blocks"]):
            for var, wp in (("hpf", os.path.join(OREF, "blocks", "%s_%d_hpf.wav" % (p["chunk_id"], i))),
                            ("raw2", os.path.join(SRC, "v2", "blocks", "%s_%d_raw.wav" % (p["chunk_id"], i)))):
                if (p["chunk_id"], i, var) in done: continue
                est = ab.est_inr(b["block_s"])
                try: bud.charge(est)
                except ab.BudgetStop: print("STOP"); return
                res = ot_send.send_block(lambda w: gw.post_stt(w, ot_send.STT_MODEL, mode), open(wp, "rb").read())
                resp = res["resp"] if res["ok"] else None
                row = {"chunk_id": p["chunk_id"], "block_idx": i, "variant": var, "ok": res["ok"], "http_status": res["http_status"], "est_inr": round(est, 4)}
                if resp:
                    t = (resp.get("transcript") or "").strip()
                    row.update(chars=len(t), words=len(t.split()), lang=resp.get("language_code"), lang_prob=resp.get("language_probability"))
                    os.makedirs(os.path.join(OREF, "sarvam"), exist_ok=True)
                    json.dump(resp, open(os.path.join(OREF, "sarvam", "%s_%d_%s.json" % (p["chunk_id"], i, var)), "w"), ensure_ascii=False)
                ab.jl_append(os.path.join(OREF, "sarvam.jsonl"), row)
                ab.jl_append(os.path.join(OREF, "ledger.jsonl"), ot_send.ledger_line(p["chunk_id"], i, b["block_s"], round(est, 4) if res["ok"] else 0.0,
                             (resp or {}).get("request_id"), "", "", res["http_status"], res["error"], mode))
    print("spent", round(bud.spent, 3))

def report():
    raw = {(r["chunk_id"], r["block_idx"]): r for r in ab.jl_read(os.path.join(SRC, "v2", "sarvam.jsonl")) if r.get("variant") == "raw"}
    proc = {(r["chunk_id"], r["block_idx"]): r for r in ab.jl_read(os.path.join(SRC, "v2", "sarvam.jsonl")) if r.get("variant") == "proc"}
    me = ab.jl_read(os.path.join(OREF, "sarvam.jsonl"))
    hpf = {(r["chunk_id"], r["block_idx"]): r for r in me if r["variant"] == "hpf" and r["ok"]}
    raw2 = {(r["chunk_id"], r["block_idx"]): r for r in me if r["variant"] == "raw2" and r["ok"]}
    ks = sorted(set(raw) & set(hpf) & set(raw2))
    S = lambda d, f: sum(d[k][f] for k in ks)
    cmp_ = lambda a, b: (sum(a[k]["chars"] > b[k]["chars"] for k in ks), sum(a[k]["chars"] < b[k]["chars"] for k in ks), sum(abs(a[k]["chars"] - b[k]["chars"]) for k in ks))
    print("pairs", len(ks), "chars raw/raw2/hpf/proc_v2", S(raw, "chars"), S(raw2, "chars"), S(hpf, "chars"), S(proc, "chars"),
          "words", S(raw, "words"), S(raw2, "words"), S(hpf, "words"), S(proc, "words"))
    print("raw2 vs raw more/less/sum|d|", cmp_(raw2, raw), "hpf vs raw", cmp_(hpf, raw), "proc vs raw", cmp_(proc, raw))
    sp = ab.jl_read(os.path.join(OREF, "speech.jsonl"))
    print("silero chunks", len(sp), "raw_s", round(sum(r["raw_speech_s"] for r in sp), 1), "hpf_s", round(sum(r["hpf_speech_s"] for r in sp), 1))
    print("budget", open(os.path.join(OREF, "budget.json")).read() if os.path.exists(os.path.join(OREF, "budget.json")) else None)

globals()[sys.argv[1]]()
