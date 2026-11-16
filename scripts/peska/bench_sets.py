#!/usr/bin/env python3
"""Build the peska-bench sets (lap film only, plus N4 open-face claims). Fixed seed, lists fixed in code.
Writes bench/sets.json: {"clips": {clip: dur}, "items": [{id,set,text,clip,t0,t1,src}...], "meta": {...}}
Sets: P-qwen, P-gem (matched); N1 wrong operation, N2 wrong time, N3 counterfactual swap, N4 cross film."""
import json, random, re, subprocess, sys
from pathlib import Path

HOME = Path.home()
BENCH = HOME / "eta-data/orbox-staging/film/peska/bench"
QWEN = HOME / "eta-data/orbox-staging/film/captions-qwen/sim-lap-chole/derived/film-claims.json"
GEM = HOME / "wt/or-box-demo/public/cases/sim-lap-chole/derived/370124-captions-demo-clips.json"
OPEN = HOME / "eta-data/orbox-staging/film/peska/inputs-open-qwen-r1.json"
MEDIA = HOME / "wt/or-box-demo/public/cases/sim-lap-chole/media/field"
SEED = 20261116

# ---- fixed vocabularies -------------------------------------------------------------------
INSTR = {  # vocabulary word -> regex that finds it in a claim
    "grasper": r"\bgraspers?\b", "hook": r"\bhooks?\b", "scissors": r"\bscissors?\b",
    "clip applier": r"\bclip appliers?\b", "suction": r"\bsuction\b", "drain": r"\bdrains?\b",
    "needle holder": r"\bneedle holders?\b", "stapler": r"\bstaplers?\b",
    "retrieval bag": r"\b(?:retrieval |specimen )?bags?\b", "trocar": r"\btrocars?\b"}
ACT = {  # base -> (s form, ing form, ed form), regex over verb forms
    "grasps": ("grasps", "grasping", "grasped", r"\bgrasp(?:s|ing|ed)?\b"),
    "cuts": ("cuts", "cutting", "cut", r"\bcut(?:s|ting)?\b"),
    "clips": ("clips", "clipping", "clipped", r"\bclip(?:s|ping|ped)?\b(?! applier)"),
    "sutures": ("sutures", "suturing", "sutured", r"\bsuturing\b|\bsutured\b"),
    "coagulates": ("coagulates", "coagulating", "coagulated", r"\bcoagulat(?:es|ing|ed|e)\b"),
    "irrigates": ("irrigates", "irrigating", "irrigated", r"\birrigat(?:es|ing|ed|e)\b"),
    "retracts": ("retracts", "retracting", "retracted", r"\bretract(?:s|ing|ed)\b")}
GENERIC = re.compile(r"camera|laparoscope|\blens\b|in view|field is|obscur|blur|smoke|spray|fog|nothing|empty|out of "
                     r"|screen|\bimage|\bframe|video|transition|no instrument|not visible|unclear", re.I)
CONTENT = re.compile(r"grasper|forceps|hook|scissor|suction|needle|stapler|drain|trocar|\bbag|instrument|probe|dissector"
                     r"|retractor|cautery|shaft|\bjaw|\btip\b|grasp|\bcut|dissect|retract|coagulat|irrigat|suture|knot"
                     r"|\bpull|\blift|\bhold|expos|manipulat|releas|engag|divid|transect|extract|\bclip|tissue|liver"
                     r"|gallbladder|duct|cystic|arter|omentum|\bfat\b|peritone|adhesion|vessel|\bbed\b|fundus|stump|bile"
                     r"|blood", re.I)
NAMED = re.compile(r"grasper|forceps|hook|scissor|suction|needle|stapler|drain|trocar|\bbag|probe|dissector|retractor"
                   r"|suture|dissect|instrument|\btip\b|grasp|retract|irrigat|coagulat|\bcut", re.I)
CF_FALLBACK = [  # claim names no vocabulary word: six sentences from other operations (fixed)
    "surgeon drives a burr against the femoral condyle under arthroscopic saline",
    "flexible cystoscope tip passes the bladder neck into a clear bladder",
    "colonoscope advances round a bowel fold with a polyp snared",
    "cataract lens fragments are aspirated through a corneal incision",
    "bone flap lifted from the skull with the dura exposed",
    "inguinal hernia mesh fixed over the cord with interrupted sutures",
]
N1_SENT = [  # 48 wrong-operation sentences, Qwen claim shape and length (fixed)
    "shaver clears synovium from the medial femoral condyle.",                    # knee arthroscopy
    "probe palpates the torn meniscus at the posterior horn.",
    "grasper holds the anterior cruciate ligament stump near the notch.",
    "burr shapes the intercondylar notch; saline irrigation clears bone dust.",
    "suture passer threads the lateral meniscus edge in the knee joint.",
    "instrument tip rests on the patellar cartilage in the suprapatellar pouch.",
    "radiofrequency wand ablates frayed articular cartilage on the tibial plateau.",
    "anchor driver seats a suture anchor in the glenoid rim.",                    # shoulder arthroscopy
    "shaver debrides the rotator cuff tendon edge in the subacromial space.",
    "probe lifts the labrum from the glenoid neck; humeral head visible.",
    "suture hook passes a stitch through the torn supraspinatus tendon.",
    "grasper pulls the biceps tendon into the joint; synovium is red.",
    "radiofrequency probe releases the coracoacromial ligament.",
    "lung is collapsed and the instrument tip slides along the pleura.",        # thoracoscopy
    "stapler divides the lung parenchyma along the fissure.",
    "grasper holds the lower lobe; ribs visible at the chest wall.",
    "suction clears pleural fluid from the costophrenic angle.",
    "endoscopic scissors open the pulmonary ligament near the diaphragm.",
    "instrument tip retracts the upper lobe to expose the hilum.",
    "clip applier closes the azygos branch beside the oesophagus.",
    "cystoscope enters the bladder; trabeculated wall and both ureteric orifices visible.",  # cystoscopy
    "resectoscope loop shaves the prostatic lobe near the verumontanum.",
    "grasping forceps pick a stone fragment from the bladder floor.",
    "laser fibre fragments the stone in the lower pole calyx.",
    "stent guidewire advances into the ureteric orifice.",
    "biopsy forceps take a sample from the red patch on the bladder dome.",
    "irrigation fluid clears blood from the bladder neck.",
    "colonoscope advances through the sigmoid; haustral folds visible.",         # colonoscopy
    "snare loop closes round a pedunculated polyp on the descending colon.",
    "biopsy forceps sample flat mucosa in the caecum near the valve.",
    "injection needle lifts the polyp base with saline in the rectum.",
    "clip closes the mucosal defect after polyp removal in the colon.",
    "scope retroflexes in the rectum to inspect the anal verge.",
    "inguinal ring opened and the spermatic cord lifted on a tape.",              # open hernia
    "scissors divide the external oblique aponeurosis over the groin.",
    "mesh sutured to the pubic tubercle with a running stitch.",
    "retractor holds the skin edge; the hernia sac is dissected free.",
    "surgeon ties the sac neck and returns the contents to the abdomen.",
    "needle holder closes the external oblique layer with a continuous suture.",
    "high-speed drill opens a burr hole in the skull bone.",                     # craniotomy
    "dural scissors open the dura over the frontal lobe.",
    "bipolar forceps coagulate a cortical vein beside the brain surface.",
    "retractor blade holds the brain edge; operating microscope field is deep.",
    "suction tip removes cerebrospinal fluid from the sylvian fissure.",
    "bone flap replaced and fixed with titanium plates and screws.",
    "phaco probe emulsifies the nucleus through a corneal incision.",             # cataract
    "capsulorhexis forceps tear a circular opening in the anterior lens capsule.",
    "irrigation and aspiration tip clears cortex from the capsular bag.",
]
assert len(N1_SENT) == 48, len(N1_SENT)


def probe_dur(p):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)],
                       capture_output=True, text=True, check=True)
    return float(r.stdout)


def swap_vocab(text, rng):
    """One counterfactual swap of the instrument or the action (fixed vocabulary). Returns new text or None."""
    spots = []
    for w, rx in INSTR.items():
        for m in re.finditer(rx, text, re.I):
            spots.append(("i", w, m))
    for w, (s, ing, ed, rx) in ACT.items():
        for m in re.finditer(rx, text, re.I):
            spots.append(("a", w, m))
    if not spots:
        return None
    kind, w, m = rng.choice(spots)
    if kind == "i":
        new = rng.choice([x for x in INSTR if x != w])
        return text[:m.start()] + new + text[m.end():]
    new = rng.choice([x for x in ACT if x != w])
    s, ing, ed, _ = ACT[new]
    f = m.group(0).lower()
    rep = ing if f.endswith("ing") else (ed if f.endswith("ed") else s)
    return text[:m.start()] + rep + text[m.end():]


def counterfactual_set(text):
    """Six swaps made by code from the claim text (deterministic from the text). Used by R3 and by N3."""
    import hashlib
    rng = random.Random(int(hashlib.sha256(text.encode()).hexdigest()[:12], 16))
    ins = [w for w, rx in INSTR.items() if re.search(rx, text, re.I)]
    act = [w for w, v in ACT.items() if re.search(v[3], text, re.I)]
    if not ins and not act:
        return list(CF_FALLBACK)
    out = []
    def sub_i(w, new):
        return re.sub(INSTR[w], new, text, count=1, flags=re.I)
    def sub_a(w, new):
        m = re.search(ACT[w][3], text, re.I)
        s, ing, ed, _ = ACT[new]
        f = m.group(0).lower()
        return text[:m.start()] + (ing if f.endswith("ing") else (ed if f.endswith("ed") else s)) + text[m.end():]
    ni = 3 if (ins and act) else (6 if ins else 0)
    na = 6 - ni
    if ins:
        w = ins[0]
        cands = [x for x in INSTR if x != w]
        rng.shuffle(cands)
        out += [sub_i(w, x) for x in cands[:ni]]
    if act:
        w = act[0]
        cands = [x for x in ACT if x != w]
        rng.shuffle(cands)
        out += [sub_a(w, x) for x in cands[:na]]
    return out[:6] if len(out) >= 6 else (out + CF_FALLBACK)[:6]


def main():
    rng = random.Random(SEED)
    clips = {p.stem: probe_dur(p) for p in sorted(MEDIA.glob("*.mp4"))}
    q = json.load(open(QWEN))["claims"]
    ranges = [(c["claim_id"].rsplit("-c", 1)[0], float(c["t_rel_start_s"]), float(c["t_rel_end_s"])) for c in q]
    items = []

    def add(set_, text, clip, t0, t1, src):
        items.append(dict(id=f"{set_}-{len(items):05d}", set=set_, text=text, clip=clip, t0=t0, t1=t1, src=src))

    # P-qwen
    pq = [c for c in q if CONTENT.search(c["text"]) and not GENERIC.search(c["text"])]
    for c in pq:
        add("P-qwen", c["text"], c["claim_id"].rsplit("-c", 1)[0], float(c["t_rel_start_s"]), float(c["t_rel_end_s"]), c["claim_id"])
    # P-gem
    g = json.load(open(GEM))
    cl_of = {"lc-early-field": "00-early-field", "lc-gb-off-bed": "01-gb-off-bed",
             "lc-stump-suture": "02-stump-suture", "lc-empty-bed-out": "03-empty-bed-out"}
    ng = 0
    for c in g["clips"]:
        clip = c["file"].replace(".mp4", "")
        for i, cap in enumerate(c["captions"]):
            if GENERIC.search(cap["text"]) or not CONTENT.search(cap["text"]):
                continue
            add("P-gem", cap["text"], clip, float(cap["t_start_s"]), float(cap["t_end_s"]), f"{clip}-g{i:03d}")
            ng += 1
    # N1: each sentence on 5 real ranges
    for s in N1_SENT:
        for _ in range(5):
            clip, a, b = rng.choice(ranges)
            add("N1", s, clip, a, b, "N1")
    # N2: a named claim placed on a range of a different clip
    named = [c for c in pq if NAMED.search(c["text"])]
    rng.shuffle(named)
    for c in named[:300]:
        sc = c["claim_id"].rsplit("-c", 1)[0]
        other = [r for r in ranges if r[0] != sc]
        clip, a, b = rng.choice(other)
        add("N2", c["text"], clip, a, b, c["claim_id"])
    # N3: swap of instrument or action at the claim's own range
    n3 = 0
    for c in pq:
        new = swap_vocab(c["text"], rng)
        if new and new.lower() != c["text"].lower():
            add("N3", new, c["claim_id"].rsplit("-c", 1)[0], float(c["t_rel_start_s"]), float(c["t_rel_end_s"]), c["claim_id"])
            n3 += 1
    # N4: open-face claims on lap ranges (2 placements each)
    oc = json.load(open(OPEN))["claims"]
    for c in oc:
        for _ in range(2):
            clip, a, b = rng.choice(ranges)
            add("N4", c["text"], clip, a, b, c["claim_id"])
    # cf sets for every item text (R3)
    cf = {}
    for it in items:
        if it["text"] not in cf:
            cf[it["text"]] = counterfactual_set(it["text"])
    meta = dict(seed=SEED, counts={s: sum(1 for i in items if i["set"] == s) for s in ["P-qwen", "P-gem", "N1", "N2", "N3", "N4"]},
                qwen_claims=len(q), note="N1 48 sentences x 5 ranges")
    BENCH.mkdir(parents=True, exist_ok=True)
    json.dump(dict(clips=clips, items=items, cf=cf, meta=meta), open(BENCH / "sets.json", "w"), indent=1)
    print(meta)


if __name__ == "__main__":
    main()
