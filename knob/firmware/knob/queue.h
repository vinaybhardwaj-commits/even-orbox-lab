// Flash queue: one JSON file per entry in LittleFS (/q), seq counter in NVS (survives reboot, only grows).
#pragma once
#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <vector>
#include <algorithm>

class Queue {
 public:
  Preferences p;
  bool ok = false;
  uint32_t bootId = 0;
  bool begin() {
    if (!LittleFS.begin(true)) return false;
    if (!LittleFS.exists("/q")) LittleFS.mkdir("/q");
    p.begin("knobq", false);
    bootId = p.getUInt("boot", 0) + 1;
    p.putUInt("boot", bootId);
    ok = true;
    return true;
  }
  uint32_t seq() { return p.getUInt("seq", 0); }
  uint32_t bump() {  // counter is committed before the entry file is written
    uint32_t s = p.getUInt("seq", 0) + 1;
    p.putUInt("seq", s);
    return s;
  }
  static String path(uint32_t s) { char b[40]; snprintf(b, sizeof b, "/q/%010lu.json", (unsigned long)s); return String(b); }
  // tms: epoch ms of the event when the clock was synced at creation, else 0 (then the uptime anchor decides after the first welcome).
  bool push(uint32_t s, const String &caseId, const String &body, const String &line, int off, uint32_t upMs, long long tms = 0) {
    JsonDocument d;
    d["seq"] = s; d["caseId"] = caseId; d["line"] = line; d["off"] = off;
    d["up_ms"] = upMs; d["boot"] = bootId; d["clock"] = tms != 0;
    if (tms) d["t_ms"] = tms;
    d["body"] = serialized(body);
    File f = LittleFS.open(path(s), "w");
    if (!f) return false;
    size_t n = serializeJson(d, f);
    f.close();
    return n > 0;
  }
  bool remove(uint32_t s) { return LittleFS.remove(path(s)); }
  bool has(uint32_t s) { return LittleFS.exists(path(s)); }
  bool get(uint32_t s, JsonDocument &d) {
    File f = LittleFS.open(path(s), "r");
    if (!f) return false;
    DeserializationError e = deserializeJson(d, f);
    f.close();
    return !e;
  }
  bool put(uint32_t s, JsonDocument &d) {
    File f = LittleFS.open(path(s), "w");
    if (!f) return false;
    size_t n = serializeJson(d, f);
    f.close();
    return n > 0;
  }
  /** All queued seqs, ascending. */
  void seqs(std::vector<uint32_t> &out) {
    out.clear();
    File d = LittleFS.open("/q");
    if (!d) return;
    for (File f = d.openNextFile(); f; f = d.openNextFile()) out.push_back((uint32_t)atol(f.name()));
    std::sort(out.begin(), out.end());
  }
  int length() {
    int c = 0;
    File d = LittleFS.open("/q");
    if (!d) return -1;
    for (File f = d.openNextFile(); f; f = d.openNextFile()) c++;
    return c;
  }
  void list(Print &out) {
    File d = LittleFS.open("/q");
    for (File f = d.openNextFile(); f; f = d.openNextFile()) {
      String s = f.readString();
      JsonDocument j;
      if (deserializeJson(j, s)) { out.printf("  %s (unreadable)\n", f.name()); continue; }
      out.printf("  seq=%u boot=%u off=%d clock=%s line=\"%s\"\n", (unsigned)(j["seq"] | 0), (unsigned)(j["boot"] | 0),
                 (int)(j["off"] | 0), (j["t_ms"].is<long long>() || (j["clock"] | false)) ? "set" : ((j["unk"] | false) ? "UNKNOWN(never sent)" : "pending"), (const char *)(j["line"] | ""));
    }
  }
  int clear() {
    int c = 0;
    File d = LittleFS.open("/q");
    String names[64];
    int n = 0;
    for (File f = d.openNextFile(); f && n < 64; f = d.openNextFile()) names[n++] = String("/q/") + f.name();
    for (int i = 0; i < n; i++) if (LittleFS.remove(names[i])) c++;
    return c;
  }
};
