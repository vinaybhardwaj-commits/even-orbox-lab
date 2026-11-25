#!/bin/bash
# usage: flash.sh <sketch-dir> [build-path]
export PATH=$HOME/crowpanel/bin:$PATH
SK=${1:?sketch dir}; BP=${2:-/tmp/knob-build}
cd ~/crowpanel/knob-fw
exec tools/logger_guard.sh arduino-cli upload --profile knob -p /dev/ttyACM0 --input-dir "$BP" "$SK"
