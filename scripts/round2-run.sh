#!/usr/bin/env bash
# Round 2 driver: one variant = two full lap runs (r1, r2; no claims) + one wrong-stub run on the first 90 s of lap clip 02.
# Usage: scripts/round2-run.sh <name> [build-captions flags...]     (V6 style: RUNS=3, ECHO=0)
set -u
name=$1; shift
S=$HOME/eta-data/orbox-staging/film/captions-qwen/round2/$name
MD=/home/eta/wt/or-box-demo/public/cases/sim-lap-chole/media/field
P=public/cases/sim-lap-chole
mkdir -p "$S"
for r in $(seq 1 "${RUNS:-2}"); do
  node scripts/build-captions.mjs $P --media-dir $MD --out "$S/r$r" --tag "r2-$name-r$r" --no-claims "$@" > "$S/r$r.log" 2>&1 &
done
if [ "${ECHO:-1}" = 1 ]; then
  node scripts/build-captions.mjs $P --media-dir $MD --out "$S/echo" --tag "r2-$name-echo" --no-claims --only 02-stump-suture.mp4 --head 90 --stub "Laparoscopic appendicectomy" "$@" > "$S/echo.log" 2>&1 &
fi
wait
echo "done $name"
