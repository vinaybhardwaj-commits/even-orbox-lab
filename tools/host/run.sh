#!/bin/bash
# Compiles and runs the knob's code on this PC (no device). AJ=<ArduinoJson src> overrides the arduino-cli cache. Needs g++ and the ArduinoJson 7 headers from the arduino-cli cache.
set -e
cd "$(dirname "$0")"
AJ=${AJ:-$(ls -d $HOME/.arduino15/internal/ArduinoJson_*/ArduinoJson/src | head -1)}
g++ -std=c++17 -O1 -Wall -Wno-unused-variable -Wno-unused-function -I. -I"$AJ" main.cpp -o /tmp/knob-golden-host
/tmp/knob-golden-host
g++ -std=c++17 -O1 -Wall wsq-test.cpp -o /tmp/knob-wsq-host
/tmp/knob-wsq-host
g++ -std=c++17 -O1 -Wall -Wno-unused-variable -Wno-unused-function -I. -I"$AJ" cursor-test.cpp -o /tmp/knob-cursor-host
/tmp/knob-cursor-host
g++ -std=c++17 -O1 -Wall -Wno-unused-variable -Wno-unused-function -I. -I"$AJ" contract-test.cpp -o /tmp/knob-contract-host
/tmp/knob-contract-host
