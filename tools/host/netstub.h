// The knob without the device: knob/queue.h, nav.h and net.h over the fakes in stubs/, with the globals knob.ino declares before it includes net.h.
// Needs -Istubs, -I. and the folder cut.sh wrote to.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <WebSocketsClient.h>
#include "../../knob/queue.h"
#include "../../knob/nav.h"

#define FW_VERSION "host"
static Preferences cfg;
static Queue Q;
#include "knob-tz.inc"
static Menu menus[2];
static int curMenu = 0;
static nav::State ns;
static std::vector<int> flashes;   // ledFlash kinds: 1 green, 2 amber, 3 red
static void ledFlash(int kind) { flashes.push_back(kind); }
#include "../../knob/net.h"
