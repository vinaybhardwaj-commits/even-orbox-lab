#!/bin/bash
# usage: build.sh [sketch-dir=knob] [build-path=/tmp/knob-build]
export PATH=$HOME/crowpanel/bin:$PATH
SK=${1:-knob}; BP=${2:-/tmp/knob-build}
cd ~/crowpanel/knob-fw
FL="-DWEBSOCKETS_MAX_DATA_SIZE=32768 -DLV_CONF_INCLUDE_SIMPLE -I$HOME/crowpanel/knob-fw/$SK"
arduino-cli compile --profile knob --build-path "$BP" \
  --build-property "compiler.cpp.extra_flags=$FL" --build-property "compiler.c.extra_flags=$FL" "$SK"
