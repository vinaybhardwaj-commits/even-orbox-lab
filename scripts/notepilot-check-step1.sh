#!/bin/bash
# Note pilot no-note check for step 1: (a) no step 1 script has a code line that names or opens notes.json (comments excluded),
# (b) per case: number of model requests, text characters and distinct prompt hashes from the run log written by notepilot-hook.mjs.
cd "$(dirname "$0")"; NP=$HOME/eta-data/orbox-staging/film/note-pilot
echo "== (a) code lines naming notes.json in step 1 scripts (comment-only lines removed)"
for f in notepilot-frames.py notepilot-cut.py notepilot-read.sh notepilot-hook.mjs notepilot-build-captions.mjs notepilot-lib.mjs notepilot-account.mjs; do
  n=$(grep -n "notes\.json\|notes_json" "$f" | grep -v -E '^[0-9]+:\s*(#|//)' | grep -v -E '"""|Never opens|never reads|never from' | wc -l); echo "$f: $n"; done
echo "== (b) prompt log per case (requests, total chars of text, min/max chars, distinct hashes, image blocks)"
for c in C118 C104 C121 C224; do python3 - "$NP/$c/read/prompts.jsonl" "$c" <<'P'
import json,sys
r=[json.loads(l) for l in open(sys.argv[1])]; ch=[x['chars'] for x in r]
print(sys.argv[2],'requests',len(r),'text chars total',sum(ch),'min',min(ch),'max',max(ch),'distinct hashes',len({x['sha256'] for x in r}),'images',sum(x['images'] for x in r))
P
done
echo "== (c) step 1 inputs: operation name only; pack meta.json keys"
for c in C118 C104 C121 C224; do python3 -c "import json,sys;print('$c',sorted(json.load(open('$NP/$c/pack/meta.json'))))"; done
