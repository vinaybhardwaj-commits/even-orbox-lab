#!/usr/bin/env bash
# Round 2, comparison models through the pool: r1 = full lap (4 clips), r2 = clip 01 again (repeat pair), echo = wrong stub, first 90 s of clip 02.
# Usage: scripts/round2-run-pool.sh <name> <model> [build-captions flags...]   (needs LLM_POOL_URL and LLM_POOL_TOKEN_FILE in the environment)
set -u
name=$1; model=$2; shift 2
S=$HOME/eta-data/orbox-staging/film/captions-qwen/round2/$name
MD=/home/eta/wt/or-box-demo/public/cases/sim-lap-chole/media/field
P=public/cases/sim-lap-chole
mkdir -p "$S"
C="--model $model --route pool --no-claims --media-dir $MD"
node scripts/build-captions.mjs $P $C --out "$S/r1" --tag "r2-$name-r1" "$@" > "$S/r1.log" 2>&1 &
node scripts/build-captions.mjs $P $C --out "$S/r2" --tag "r2-$name-r2" --only 01-gb-off-bed.mp4 "$@" > "$S/r2.log" 2>&1 &
node scripts/build-captions.mjs $P $C --out "$S/echo" --tag "r2-$name-echo" --only 02-stump-suture.mp4 --head 90 --stub "Laparoscopic appendicectomy" "$@" > "$S/echo.log" 2>&1 &
wait; echo "done $name"
