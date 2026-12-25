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
g++ -std=c++17 -O1 -Wall hold-test.cpp -o /tmp/knob-hold-host
/tmp/knob-hold-host
./cut.sh /tmp/knob-cut
F="-std=c++17 -O1 -Wall -Wno-unused-variable -Wno-unused-function -Wno-format -Istubs -I. -I/tmp/knob-cut"
g++ $F -I"$AJ" queue-test.cpp -o /tmp/knob-queue-host
/tmp/knob-queue-host
g++ $F -I"$AJ" proto-test.cpp -o /tmp/knob-proto-host
/tmp/knob-proto-host
g++ $F -I"$AJ" knob-test.cpp -o /tmp/knob-ino-host
/tmp/knob-ino-host
# the review's simulation (sim/): the real firmware headers against a gateway, an app, a person and power cuts. Exit code 1 on any violation that
# does not start with "(". `real`: only the refusals that the app's rules give. For a shortest sequence: /tmp/knob-sim trace <seed> "<violation>" real
AJ="$AJ" ./sim/build.sh sim.cpp /tmp/knob-sim
/tmp/knob-sim orders
NOSHORT=1 /tmp/knob-sim random 1 4000 real
# the screen code, when LVGL 9.1.0 is there
if [ -n "$LVGL" ]; then SRC=ui-test.cpp AJ="$AJ" ./ui-shot.sh /tmp/knob-ui-test | grep -v '^UI:'; else echo "ui-test skipped: set LVGL=<lvgl 9.1.0 dir>"; fi
