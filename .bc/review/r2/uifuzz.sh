#!/bin/bash
# usage: uifuzz.sh [runs] [seed]     B=<folder with the LVGL archive that tools/host/ui-shot.sh builds> (default /tmp/knob-ui-build)
set -e
cd "$(dirname "$0")"; FW=$(cd ../../../knob && pwd); LVGL=${LVGL:-/home/claude/fw-deps/lvgl}
LIB=$(ls ${B:-/tmp/knob-ui-build}/*.a | head -1); D=$(mktemp -d /tmp/rev-ui.XXXXXX); trap 'rm -rf "$D"' EXIT
awk '/^\/\/ ---- UI \(LVGL 9/{on=1} /^\/\/ ---- input -> nav/{on=0} on' "$FW/knob.ino" | sed 's/static int textH(const String &t, const lv_font_t \*f, int w) {/& textChars += t.length();/' > "$D/ui-cut.inc"
{ echo 'static void startFromFlash() {'; awk '/---- end of state from flash ----/{on=0} on{print} /---- state from flash/{on=1}' "$FW/knob.ino"; echo '}'; } > "$D/boot-cut.inc"
for P in 360 240; do
  g++ -std=c++17 -O1 -g -fsanitize=address,undefined -w -DPANEL=$P -DLV_CONF_INCLUDE_SIMPLE -I"$D" -Istubs -I. -I"$FW" -I"$LVGL" -I../../../tools/host -I"${AJ:-/home/claude/fw-deps/ArduinoJson/src}" uifuzz.cpp "$LIB" -o "$D/uifuzz$P"
  ASAN_OPTIONS=detect_leaks=0 "$D/uifuzz$P" "${1:-3000}" "${2:-1}"
done
