#!/bin/bash
# usage: nav-diff.sh [runs=3000] [steps=60] [seeds="1 2 3 4 5"]. Random inputs through ref/nav.ts (node 22) and knob/nav.h; the whole screen, mode, rows
# and effect are compared after every step. AJ=<ArduinoJson src> overrides the arduino-cli cache.
set -e
cd "$(dirname "$0")"
AJ=${AJ:-$(ls -d $HOME/.arduino15/internal/ArduinoJson_*/ArduinoJson/src | head -1)}
B=/tmp/knob-nav-diff
mkdir -p "$B"
g++ -std=c++17 -O1 -Wall -Wno-unused-variable -Wno-unused-function -I. -I"$AJ" nav-diff.cpp -o "$B/nav-diff"
rc=0
for seed in ${3:-1 2 3 4 5}; do
  echo "seed $seed"
  node --experimental-strip-types --no-warnings nav-diff.mjs make "$B" "$seed" "${1:-3000}" "${2:-60}"
  "$B/nav-diff" "$B/menus.json" "$B/runs.jsonl" > "$B/got.jsonl"
  node --experimental-strip-types --no-warnings nav-diff.mjs compare "$B" || rc=1
done
exit $rc
