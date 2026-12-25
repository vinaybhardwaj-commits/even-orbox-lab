// Review stub: the simulation plays the ws task itself (it calls net::wsEvent and reads txq and ctlq), so the client only keeps the reconnect interval.
#pragma once
#include <Arduino.h>
enum WStype_t { WStype_ERROR, WStype_DISCONNECTED, WStype_CONNECTED, WStype_TEXT };
struct WebSocketsClient {
  uint32_t interval = 500;
  void onEvent(void (*)(WStype_t, uint8_t *, size_t)) {}
  void enableHeartbeat(int, int, int) {}
  void setReconnectInterval(uint32_t ms) { interval = ms; }
  void beginSslWithCA(const char *, int, const char *, const char *, const char *) {}
  void disconnect() {}
  void loop() {}
  bool sendTXT(const String &) { return true; }
  bool isConnected() { return false; }
};
