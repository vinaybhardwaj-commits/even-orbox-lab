// Review stub: NVS. One change is one step, as in LittleFS.h.
#pragma once
#include <Arduino.h>
#include <LittleFS.h>
#include <map>
static std::map<std::string, std::string> nvs;
struct Preferences {
  std::string ns_;
  bool begin(const char *n, bool = false) { ns_ = std::string(n) + "/"; return true; }
  bool isKey(const char *k) { return nvs.count(ns_ + k) != 0; }
  uint32_t getUInt(const char *k, uint32_t d = 0) { return isKey(k) ? (uint32_t)std::stoul(nvs[ns_ + k]) : d; }
  void put(const char *k, const std::string &v) { flash.step(std::string("nvs ") + k); nvs[ns_ + k] = v; }
  void putUInt(const char *k, uint32_t v) { put(k, std::to_string(v)); }
  int getInt(const char *k, int d = 0) { return isKey(k) ? std::stoi(nvs[ns_ + k]) : d; }
  void putInt(const char *k, int v) { put(k, std::to_string(v)); }
  String getString(const char *k, const char *d = "") { return isKey(k) ? String(nvs[ns_ + k]) : String(d); }
  void putString(const char *k, const String &v) { put(k, v.c_str()); }
  void remove(const char *k) { nvs.erase(ns_ + k); }
};
