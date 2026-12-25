// A fresh world for the programmes that do not use actions.h.
#pragma once
static void freshWorldLite() {
  flash = ReviewFlash(); nvs.clear(); nvsFails = false; srv = Server(); sock = Socket(); WiFi = RWiFi(); presses.clear(); found.clear(); namedMs.clear(); countedMs.clear(); namedCancelMs.clear(); opened.clear(); noticeOf_.clear();
  drawn = Drawn(); decided = 0; hasOpenPress = false; openUndo = 0; srvOff = readOff = 0; clockStepped = slowNet = false; lastSynced = false;
  T = 1798200000000LL;
  srv.cases["c1"].label = "Case c1"; srv.cases["c2"].label = "Case c2"; srv.cases["c3"].label = "Case c3";
  T -= 60000; setActive("c1"); T += 60000;
  Preferences c; c.begin("cfg"); c.putString("name", "k"); c.putString("token", "t"); c.putString("wifi_ssid_1", "theatre"); c.putString("wifi_psk_1", "12345678"); c.putString("gw_url_1", "wss://gw/ws"); c.putString("gw_net_1", "theatre"); c.putInt("net", 2);
  Serial.capture = &serialText;
}
