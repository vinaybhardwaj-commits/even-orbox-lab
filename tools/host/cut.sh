#!/bin/bash
# usage: cut.sh <out-dir>. Takes parts of knob/knob.ino, as they stand, into include files, so the tests run the knob's own lines.
set -e
INO=$(cd "$(dirname "$0")/../../knob" && pwd)/knob.ino
B=$1; mkdir -p "$B"
grep '^static const int TZ_MIN' "$INO" > "$B/knob-tz.inc"
awk '/^static void feed\(/{on=1} on{print} on&&/^}/{exit}' "$INO" > "$B/knob-feed.inc"
{ echo 'static void startFromFlash() {'; awk '/---- end of state from flash ----/{on=0} on{print} /---- state from flash/{on=1}' "$INO"; echo '}'; } > "$B/knob-boot.inc"
grep -q 'nav::step' "$B/knob-feed.inc" || { echo "cut: feed() was not found in knob.ino" >&2; exit 1; }
[ "$(wc -l < "$B/knob-boot.inc")" -gt 2 ] || { echo "cut: the state-from-flash lines were not found in knob.ino" >&2; exit 1; }
# the screen code: from its first marker line to the line before the next part
awk '/^\/\/ ---- UI \(LVGL 9/{on=1} /^\/\/ ---- input -> nav/{on=0} on' "$INO" > "$B/ui-cut.inc"
grep -q '^static void uiRender(' "$B/ui-cut.inc" || { echo "cut: the screen code was not found in knob.ino" >&2; exit 1; }
