#!/bin/bash
# Note pilot step 1b: run the M4 reader (--variant v1,v3,v1d) over the frames of one case. Context = the operation name only.
# Usage: notepilot-read.sh <case> "<recorded operation>"     (the operation name comes from survey.tsv, never from notes.json)
set -euo pipefail
CASE=$1; OP=$2
HERE=$(cd "$(dirname "$0")" && pwd)
NP=$HOME/eta-data/orbox-staging/film/note-pilot/$CASE
PACK=$NP/pack; mkdir -p "$PACK/media/field" "$NP/read"
printf '{"procedure": %s}\n' "$(python3 -c 'import json,sys;print(json.dumps(sys.argv[1]))' "$OP")" > "$PACK/meta.json"
# one 1 fps clip per stretch, from the frames on disk
python3 -I - "$NP" <<'P'
import sys, os, re, glob, subprocess, collections
np_ = sys.argv[1]; g = collections.defaultdict(list)
for f in sorted(glob.glob(np_ + '/frames/*.jpg')):
    m = re.match(r'p(\d+)_s(\d+)_(\d+)\.jpg', os.path.basename(f)); g[(int(m[1]), int(m[2]))].append((int(m[3]), f))
for (p, s), fr in sorted(g.items()):
    out = '%s/pack/media/field/p%d_s%02d_t%05d.mp4' % (np_, p, s, fr[0][0])
    if os.path.exists(out): continue
    lst = '%s/pack/list-%d-%d.txt' % (np_, p, s)
    t0 = fr[0][0]; lines = []
    for t, f in fr: lines.append("file '%s'\nduration 1" % f)
    open(lst, 'w').write('\n'.join(lines) + '\n')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-vf', 'fps=1', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', out + '.tmp.mp4'], check=True)
    os.replace(out + '.tmp.mp4', out); os.remove(lst)
P
NOTEPILOT_PROMPT_LOG=$NP/read/prompts.jsonl node --import "$HERE/notepilot-hook.mjs" "$HERE/notepilot-build-captions.mjs" "$PACK" \
  --out "$NP/read" --tag "notepilot-$CASE" --stub "$OP" --no-history --no-claims --variant v1,v3,v1d --temp 0.2 2>&1 | tee -a "$NP/read/run.log"
