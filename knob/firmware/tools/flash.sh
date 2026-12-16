#!/bin/bash
# usage: flash.sh <sketch-dir> [build-path]   -- flashes the knob found by its by-id path (Espressif MAC 44:BD:8D:71:D5:9C), never a fixed ttyACMn.
export PATH=$HOME/crowpanel/bin:$PATH
SK=${1:?sketch dir}; BP=${2:-/tmp/knob-build}
MAC=${KNOB_MAC:-44:BD:8D:71:D5:9C}
LINK=$(ls /dev/serial/by-id/*Espressif*"$MAC"* 2>/dev/null | head -1)
[ -n "$LINK" ] || { echo "knob ($MAC) not found in /dev/serial/by-id"; exit 3; }
PORT=$(readlink -f "$LINK")
echo "knob port: $PORT ($LINK)"
cd ~/crowpanel/knob-fw
exec tools/logger_guard.sh arduino-cli upload --profile knob -p "$PORT" --input-dir "$BP" "$SK"
