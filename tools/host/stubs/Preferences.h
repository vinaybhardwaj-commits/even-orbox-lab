// Fake NVS for host tests. A write counts as a flash change (LittleFS.h), so a power cut covers it too.
#pragma once
#include <Arduino.h>
#include <LittleFS.h>
#include <map>

struct FakeNvs {
  std::map<std::string, std::string> m;
  bool failPut = false;
  void clear() { m.clear(); failPut = false; }
};
static inline FakeNvs nvs;

class Preferences {
  std::string space;
  std::string key(const char *k) const { return space + "/" + k; }
  size_t put(const char *k, const std::string &v) {
    if (nvs.failPut || !flash.change("nvs " + key(k))) return 0;
    nvs.m[key(k)] = v; return 4;
  }
 public:
  bool begin(const char *n, bool) { space = n; return true; }
  bool isKey(const char *k) { return nvs.m.count(key(k)) != 0; }
  uint32_t getUInt(const char *k, uint32_t d = 0) { return isKey(k) ? (uint32_t)strtoul(nvs.m[key(k)].c_str(), nullptr, 10) : d; }
  int getInt(const char *k, int d = 0) { return isKey(k) ? atoi(nvs.m[key(k)].c_str()) : d; }
  String getString(const char *k, const char *d = "") { return isKey(k) ? String(nvs.m[key(k)]) : String(d); }
  size_t putUInt(const char *k, uint32_t v) { return put(k, std::to_string(v)); }
  size_t putInt(const char *k, int v) { return put(k, std::to_string(v)); }
  size_t putString(const char *k, const String &v) { return put(k, v.c_str()); }
  bool remove(const char *k) { return nvs.m.erase(key(k)) != 0; }
};
