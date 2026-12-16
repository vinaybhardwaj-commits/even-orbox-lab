#!/bin/bash
export PATH=$HOME/crowpanel/bin:$PATH
cd ~/crowpanel/k1-base
FL="-DWEBSOCKETS_MAX_DATA_SIZE=32768 -DLV_CONF_INCLUDE_SIMPLE -I$HOME/crowpanel/k1-base/knob"
arduino-cli compile --profile knob --build-path "$HOME/crowpanel/build-base-ff256e3" --build-property "compiler.cpp.extra_flags=$FL" --build-property "compiler.c.extra_flags=$FL" knob
