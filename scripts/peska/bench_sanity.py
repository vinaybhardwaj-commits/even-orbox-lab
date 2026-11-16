#!/usr/bin/env python3
"""peska-bench sanity: S1 phase prompts (repo class_prompt.txt), S2 tool sentences (ours: the repo has none),
S3 first-8-words AUC, P-gem vs N1, R1 mean, circle crop. GPU lock held for the text encoding."""
import fcntl, json, os, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import peska_score as ps
import bench_rules as br
import torch

BENCH = br.BENCH
PHASES = ["preparation", "calot triangle dissection", "clip and cut", "dissection", "packaging", "clean and coagulation", "retraction"]
TOOLS = ["grasper", "hook", "scissors", "clipper", "bipolar", "irrigator", "specimen bag"]


def main():
    import surgvlp
    from mmengine.config import Config
    E = torch.load(BENCH / "emb.pt")
    S = json.load(open(BENCH / "sets.json"))
    lines = [l.replace("\n", "") for l in open(ps.PESKA / "mini-copy/SurgVLP/tests/class_prompt.txt").readlines()]
    tool_s = [f"I use {t} in the surgical field" if t != "specimen bag" else "I put the gallbladder into the specimen bag" for t in TOOLS]
    items = [i for i in S["items"] if i["set"] in ("P-gem", "N1")]
    cut = lambda t: " ".join(t.split()[:8])
    new_texts = sorted({cut(i["text"]) for i in items} | set(br.NEG))
    texts = lines + tool_s + new_texts
    lock = open(os.path.expanduser("~/gpu.lock"), "a+")
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        cfg = Config.fromfile(str(ps.PESKA / "SurgVLP-src/tests/config_peskavlp.py"))["config"]
        model, _ = surgvlp.load(cfg.model_config, device="cuda", pretrain=str(ps.PESKA / "mini-copy/weights/PeskaVLP.pth"))
        te = []
        for k in range(0, len(texts), 64):
            tok = surgvlp.tokenize(texts[k:k + 64], device="cuda")
            with torch.no_grad():
                e = model(None, tok, mode="text")["text_emb"]
            te.append((e / e.norm(dim=-1, keepdim=True)).float().cpu())
        te = torch.cat(te)
    finally:
        fcntl.flock(lock, fcntl.LOCK_UN)
    kidx = {tuple(k): i for i, k in enumerate(E["keys"])}
    P, T = te[:7], te[7:14]
    out = {"phase_prompts": lines}
    for name, M, labels in (("S1_phase", P, PHASES), ("S2_tool", T, TOOLS)):
        res = {}
        for clip, dur in S["clips"].items():
            idx = [kidx[(clip, float(t))] for t in range(int(dur - 0.5))]
            p = (100 * E["img"]["centre"][idx] @ M.T).softmax(-1)
            top = Counter(p.argmax(-1).tolist())
            res[clip] = {labels[k]: round(v / len(idx), 3) for k, v in top.most_common()}
            res[clip]["_mean_prob"] = {labels[k]: round(float(p[:, k].mean()), 3) for k in range(7)}
        out[name] = res
    # S3
    tx = {t: te[14 + i] for i, t in enumerate(new_texts)}
    NEGM = torch.stack([tx[t] for t in br.NEG])
    sc = {"P-gem": [], "N1": []}
    for it in items:
        dur = S["clips"][it["clip"]]
        F = E["img"]["circle"][[kidx[(it["clip"], t)] for t in br.times5(it["t0"], it["t1"], dur)]]
        p = (100 * F @ torch.cat([tx[cut(it["text"])][None], NEGM]).T).softmax(-1)[:, 0]
        sc[it["set"]].append(float(p.mean()))
    out["S3_auc_Pgem_vs_N1_first8"] = round(br.auc(sc["P-gem"], sc["N1"]), 3)
    full = json.load(open(BENCH / "results.json"))
    out["S3_full_sentence_same_cell"] = [r["auc P-gem|N1"] for r in full if r["rule"] == "R1" and r["crop"] == "circle"][0]
    out["S3_n"] = {k: len(v) for k, v in sc.items()}
    json.dump(out, open(BENCH / "sanity.json", "w"), indent=1)
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
