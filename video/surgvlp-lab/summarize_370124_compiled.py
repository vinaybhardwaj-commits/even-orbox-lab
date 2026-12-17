import json
from pathlib import Path

p = Path("/Users/vinaybhardwaj/dev/surgvlp-lab/out/370124-compiled-beats.json")
d = json.loads(p.read_text())
print("device", d["device"])
print("wall_time_s", round(d["wall_time_s"], 3))
print("batch", d["batch"])
print("sample_fps", d.get("sample_fps"))
print("preprocess", d.get("preprocess"))
print("weights", d.get("weights"))
print("n_prompts", len(d["prompts"]))
print("failures", d.get("failures"))
print("did_not_score_full_proxy", d.get("did_not_score_full_proxy"))
print("json_bytes", p.stat().st_size)
print("prompts:")
for i, pr in enumerate(d["prompts"], 1):
    print(f"  P{i}. {pr}")
print()
short = ["P1-adhesions", "P2-GB-off-liver", "P3-Endobag", "P4-stump-suture", "P5-RT-drain"]
total = 0
clip_walls = 0.0
for c in d["clips"]:
    n = c["n_frames"]
    total += n
    clip_walls += c["clip_wall_s"]
    w = short[c["argmax_of_mean_0based"]]
    means = " ".join(f"{x:.4f}" for x in c["mean_softmax"])
    print("=" * 72)
    print("clip", Path(c["path"]).name)
    print("path", c["path"])
    print("window", c["window_label"])
    print("duration_s", round(c["duration_s"], 3))
    print("n_frames", n)
    print("clip_wall_s", round(c["clip_wall_s"], 3))
    print("winner_1based", c["argmax_of_mean_1based"], w)
    print("winner_prompt", c["argmax_prompt"])
    print("top2", [(x["index_1based"], round(x["prob"], 4), short[x["index_0based"]]) for x in c["top2"]])
    print("mean_softmax", means)
    print("mean_named", {short[i]: round(c["mean_softmax"][i], 4) for i in range(5)})
    order = sorted(enumerate(c["mean_softmax"]), key=lambda kv: -kv[1])
    print("rank", ", ".join(f"{i+1}:{short[i]}={v:.4f}" for i, v in order))
    # frame-level drain / stump honesty
    frames = c["frames"]
    n_p5 = sum(1 for f in frames if f["argmax"] == 4)
    n_p4 = sum(1 for f in frames if f["argmax"] == 3)
    n_p2 = sum(1 for f in frames if f["argmax"] == 1)
    n_p1 = sum(1 for f in frames if f["argmax"] == 0)
    n_p3 = sum(1 for f in frames if f["argmax"] == 2)
    print("frame_argmax_counts", {short[i]: sum(1 for f in frames if f["argmax"] == i) for i in range(5)})
print("=" * 72)
print("TOTAL_FRAMES", total)
print("SUM_CLIP_WALL_S", round(clip_walls, 3))
print("JSON_PATH", str(p))
