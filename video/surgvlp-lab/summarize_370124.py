import json
from pathlib import Path
p = Path("/Users/vinaybhardwaj/dev/surgvlp-lab/out/370124-clips-smoke.json")
d = json.loads(p.read_text())
print("device", d["device"])
print("wall_time_s", round(d["wall_time_s"], 3))
print("batch", d["batch"])
print("n_prompts", len(d["prompts"]))
print("failures", d.get("failures"))
print("json_bytes", p.stat().st_size)
print("prompts:")
for i, pr in enumerate(d["prompts"], 1):
    print(f"  {i}. {pr}")
print()
short = ["adhesiolysis","GB-bed","stump-suture","packaging","empty-bed","drain","CVS","clip-and-cut"]
total = 0
for c in d["clips"]:
    n = c["n_frames"]
    total += n
    w = short[c["argmax_of_mean_0based"]]
    t2 = short[c["top2"][1]["index_0based"]]
    means = " ".join(f"{x:.4f}" for x in c["mean_softmax"])
    print("=" * 72)
    print("clip", Path(c["path"]).name)
    print("path", c["path"])
    print("window", c["window_label"])
    print("duration_s", c["duration_s"])
    print("n_frames", n)
    print("clip_wall_s", round(c["clip_wall_s"], 3))
    print("winner_1based", c["argmax_of_mean_1based"], w)
    print("winner_prompt", c["argmax_prompt"])
    print("top2", [(x["index_1based"], round(x["prob"], 4), short[x["index_0based"]]) for x in c["top2"]])
    print("frac_argmax_7_or_8", round(c["frac_argmax_7_or_8"], 4))
    print("mean_softmax", means)
    print("mean_named", {short[i]: round(c["mean_softmax"][i], 4) for i in range(8)})
    order = sorted(enumerate(c["mean_softmax"]), key=lambda kv: -kv[1])
    print("rank", ", ".join(f"{i+1}:{short[i]}={v:.4f}" for i, v in order))
print("=" * 72)
print("TOTAL_FRAMES", total)
