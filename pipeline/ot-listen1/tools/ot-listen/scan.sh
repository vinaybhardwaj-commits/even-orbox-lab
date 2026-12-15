#!/bin/bash
# usage: scan.sh scan_list.tsv outdir logdir  -- 6 shards of speech_gate --batch (CPU, onnxruntime)
set -u
LIST=$1; OUT=$2; LOG=$3; mkdir -p "$OUT"
source ~/venvs/ot-drain/bin/activate
cd /home/eta/wt/ot-listen1-build/tools/ot-speech-gate
cut -f2 "$LIST" > "$OUT/paths.txt"
split -n l/6 -d "$OUT/paths.txt" "$OUT/shard."
for s in "$OUT"/shard.0*; do
  python -m speech_gate --batch "$s" --out "$OUT/json" --threshold 0.5 > "$LOG/$(basename $s).log" 2>&1 &
done
wait; echo done > "$OUT/DONE"
