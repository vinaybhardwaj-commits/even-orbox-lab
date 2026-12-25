#!/bin/bash
# usage: build.sh <source.cpp> <out> [firmware folder, default ../../knob] [more g++ flags]     (lives in <firmware repo>/.bc/review)
set -e
cd "$(dirname "$0")"
AJ=${AJ:-/home/claude/fw-deps/ArduinoJson/src}
SRC=$1; OUT=$2; FW=$(cd "${3:-../../knob}" && pwd); shift; shift; shift || true
D=$(mktemp -d /tmp/rev-build.XXXXXX); trap 'rm -rf "$D"' EXIT
awk '/^static void feed\(const nav::Input &in\) \{/{on=1} on{print} on&&/^\}/{exit}' "$FW/knob.ino" | sed 's/nav::step(/simStep(/' > "$D/feed-cut.inc"
grep -q simStep "$D/feed-cut.inc" || { echo "feed() not found"; exit 1; }
g++ -std=c++17 ${OPT:--O1} -g -Wall -Wno-unused-variable -Wno-unused-function -Wno-format -Wno-builtin-macro-redefined "$@" -I"$D" -Istubs -I. -I"$FW" -I../../tools/host -I"$AJ" "$SRC" -o "$OUT"
