// Review stub: NVS. One change is one step, as in LittleFS.h.
#pragma once
#include <Arduino.h>
#include <LittleFS.h>
#include <map>
static std::map<std::string, std::string> nvs;
static bool nvsFails = false;
struct Preferences {
  std::string ns_;
  bool begin(const char *n, bool = false) { ns_ = std::string(n) + "/"; return true; }
  bool isKey(const char *k) { return nvs.count(ns_ + k) != 0; }
  uint32_t getUInt(const char *k, uint32_t d = 0) { return isKey(k) ? (uint32_t)std::stoul(nvs[ns_ + k]) : d; }
  size_t put(const char *k, const std::string &v) { if (nvsFails) return 0; flash.step(std::string("nvs ") + k); nvs[ns_ + k] = v; return 4; }
  size_t putUInt(const char *k, uint32_t v) { return put(k, std::to_string(v)); }
  int getInt(const char *k, int d = 0) { return isKey(k) ? std::stoi(nvs[ns_ + k]) : d; }
  size_t putInt(const char *k, int v) { return put(k, std::to_string(v)); }
  String getString(const char *k, const char *d = "") { return isKey(k) ? String(nvs[ns_ + k]) : String(d); }
  size_t putString(const char *k, const String &v) { return put(k, v.c_str()); }
  void remove(const char *k) { nvs.erase(ns_ + k); }
};
