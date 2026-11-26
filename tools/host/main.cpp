// Host-side run of the on-device golden runner (knob/golden.h): replays ref/golden.json through knob/nav.h, plus the extra rules and the swipe fuzz.
// Build and run: tools/host/run.sh
#include <Arduino.h>
#include <ArduinoJson.h>
#include "../../knob/golden.h"
int main() { srand(12345); return golden::run(true, 500) ? 0 : 1; }
