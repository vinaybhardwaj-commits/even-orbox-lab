#!/bin/bash
# usage: ui-shot.sh [out-dir=/tmp/knob-ui]
# Draws the knob's real screen code (cut out of knob/knob.ino at build time) with LVGL 9.1.0 and the repo's lv_conf.h and fonts, into 360x360 PNG files.
# LVGL=<lvgl 9.1.0 dir> and AJ=<ArduinoJson src> override the arduino-cli library folders.
set -e
cd "$(dirname "$0")"
OUT=${1:-/tmp/knob-ui}
LVGL=${LVGL:-$(ls -d $HOME/Documents/Arduino/libraries/lvgl $HOME/Arduino/libraries/lvgl $HOME/.arduino15/internal/lvgl_*/lvgl 2>/dev/null | head -1)}
AJ=${AJ:-$(ls -d $HOME/.arduino15/internal/ArduinoJson_*/ArduinoJson/src | head -1)}
KNOB=$(cd ../../knob && pwd)
B=/tmp/knob-ui-build
mkdir -p "$B/obj" "$OUT"
FL="-O1 -DLV_CONF_INCLUDE_SIMPLE -I$KNOB -I$LVGL"
# LVGL and the fonts, compiled once (again when lv_conf.h or a font changes)
STAMP=$(cat "$KNOB"/lv_conf.h "$KNOB"/ui_icons*.c | cksum | cut -d' ' -f1)-$(echo "$LVGL" | cksum | cut -d' ' -f1)
if [ ! -f "$B/$STAMP.a" ]; then
  rm -f /tmp/knob-ui-build/obj/* /tmp/knob-ui-build/*.a
  { find "$LVGL/src" -name '*.c'; ls "$KNOB"/ui_icons*.c; } | xargs -P "$(nproc)" -I{} sh -c 'gcc '"$FL"' -w -c "$1" -o "'"$B"'/obj/$(echo "$1" | cksum | cut -d" " -f1).o"' _ {}
  ar rcs "$B/$STAMP.a" "$B"/obj/*.o
fi
# the screen code: from its first marker line in knob.ino to the line before the next part
awk '/^\/\/ ---- UI \(LVGL 9/{on=1} /^\/\/ ---- input -> nav/{on=0} on' "$KNOB/knob.ino" > "$B/ui-cut.inc"
grep -q '^static void uiRender(' "$B/ui-cut.inc" || { echo "ui-shot: the screen code was not found in knob.ino" >&2; exit 1; }
g++ -std=c++17 $FL -Wall -Wno-unused-variable -Wno-unused-function -Wno-unused-but-set-variable -Wno-format -Istubs -I. -I"$AJ" -I"$B" ui-shot.cpp "$B/$STAMP.a" -o "$B/ui-shot"
"$B/ui-shot" "$OUT"
