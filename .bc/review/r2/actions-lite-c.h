#pragma once
static void freshC() {
  T = 1798200000000LL; srv.cases["c1"].label = "Case c1"; srv.cases["c2"].label = "Case c2"; T -= 60000; setActive("c1"); T += 60000;
  Preferences c; c.begin("cfg"); c.putString("name", "k"); c.putString("token", "t"); c.putString("wifi_ssid_1", "theatre"); c.putString("wifi_psk_1", "12345678"); c.putString("gw_url_1", "wss://gw/ws"); c.putString("gw_net_1", "theatre"); c.putInt("net", 2);
}
