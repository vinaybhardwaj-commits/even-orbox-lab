#!/bin/bash
# usage: standing.sh [firmware folder]     B=<folder with the LVGL archive of tools/host/ui-shot.sh>
set -e
cd "$(dirname "$0")"; FW=$(cd "${1:-../../../knob}" && pwd); LVGL=${LVGL:-/home/claude/fw-deps/lvgl}; LIB=$(ls ${B:-/tmp/knob-ui-build}/*.a | head -1); D=$(mktemp -d /tmp/rev-st.XXXXXX); trap 'rm -rf "$D"' EXIT
awk '/^\/\/ ---- UI \(LVGL 9/{on=1} /^\/\/ ---- input -> nav/{on=0} on' "$FW/knob.ino" > "$D/ui-cut.inc"; sed -i 's/\bshorten(/shortenText(/g' "$D/ui-cut.inc"
awk '/^static void feed\(const nav::Input &in\) \{/{on=1} on{print} on&&/^\}/{exit}' "$FW/knob.ino" | sed 's/nav::step(/simStep(/' > "$D/feed-cut.inc"
{ echo 'static void startFromFlash() {'; awk '/---- end of state from flash ----/{on=0} on{print} /---- state from flash/{on=1}' "$FW/knob.ino"; echo '}'; } > "$D/boot-cut.inc"
g++ -std=c++17 -O2 -w -DLV_CONF_INCLUDE_SIMPLE -I"$D" -Istubs -I. -I"$FW" -I"$LVGL" -I../../../tools/host -I"${AJ:-/home/claude/fw-deps/ArduinoJson/src}" standing.cpp "$LIB" -o "$D/standing" && "$D/standing"
