// Flash queue: one JSON file per entry in LittleFS (/q), seq counter in NVS (survives reboot, only grows).
#pragma once
#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <vector>
#include <algorithm>

/** Writes a whole JSON file: a temporary file, its size checked after close, then renamed over `dest` (one step), so a power cut leaves the old file or
 *  the new one, never an empty or a short one. */
static inline bool writeWholeFile(const char *tmp, const char *dest, const JsonDocument &d) {
  File f = LittleFS.open(tmp, "w");
  if (!f) return false;
  size_t want = measureJson(d), n = serializeJson(d, f);
  f.close();
  bool whole = n == want && n > 0;
  if (whole) { File r = LittleFS.open(tmp, "r"); whole = r && r.size() == want; if (r) r.close(); }  // a full flash can fail at close
  if (!whole || !LittleFS.rename(tmp, dest)) { LittleFS.remove(tmp); return false; }
  return true;
}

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
    if (LittleFS.exists(TMP)) LittleFS.remove(TMP);  // left by a power cut: never renamed, so never an entry
    scan();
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
  // The queued seqs, ascending, kept in RAM: the send loop must not open files to choose an entry.
  std::vector<uint32_t> idx;
  static constexpr const char *TMP = "/q.tmp";  // outside /q
  void scan() {
    idx.clear();
    File d = LittleFS.open("/q");
    if (!d) return;
    for (File f = d.openNextFile(); f; f = d.openNextFile()) idx.push_back((uint32_t)atol(f.name()));
    std::sort(idx.begin(), idx.end());
  }
  // tms: epoch ms of the event when the clock was synced at creation, else 0 (then the uptime anchor decides after the first welcome).
  bool push(uint32_t s, const String &caseId, const String &body, const String &line, int off, uint32_t upMs, long long tms = 0, const String &label = String()) {
    JsonDocument d;
    d["seq"] = s; d["caseId"] = caseId; d["line"] = line; d["off"] = off;
    d["up_ms"] = upMs; d["boot"] = bootId; d["clock"] = tms != 0;
    if (tms) d["t_ms"] = tms;
    d["body"] = serialized(body);
    if (label.length()) d["label"] = label;
    return put(s, d);
  }
  bool remove(uint32_t s) {
    bool r = LittleFS.remove(path(s));
    if (r || !LittleFS.exists(path(s))) idx.erase(std::remove(idx.begin(), idx.end(), s), idx.end());
    return r;
  }
  bool has(uint32_t s) { return LittleFS.exists(path(s)); }
  bool get(uint32_t s, JsonDocument &d) {
    File f = LittleFS.open(path(s), "r");
    if (!f) return false;
    DeserializationError e = deserializeJson(d, f);
    f.close();
    return !e;
  }
  /** An entry file may also hold label, held and why. */
  bool put(uint32_t s, JsonDocument &d) {
    if (!writeWholeFile(TMP, path(s).c_str(), d)) return false;
    auto at = std::lower_bound(idx.begin(), idx.end(), s);
    if (at == idx.end() || *at != s) idx.insert(at, s);
    return true;
  }
  /** All queued seqs, ascending. */
  void seqs(std::vector<uint32_t> &out) { out = idx; }
  int length() { return ok ? (int)idx.size() : -1; }
  void list(Print &out) {
    File d = LittleFS.open("/q");
    for (File f = d.openNextFile(); f; f = d.openNextFile()) {
      String s = f.readString();
      JsonDocument j;
      if (deserializeJson(j, s)) { out.printf("  %s (unreadable)\n", f.name()); continue; }
      if (j["held"] | false) out.printf("  seq=%u HELD why=\"%s\"\n", (unsigned)(j["seq"] | 0), (const char *)(j["why"] | ""));
      out.printf("  seq=%u boot=%u off=%d clock=%s line=\"%s\"\n", (unsigned)(j["seq"] | 0), (unsigned)(j["boot"] | (uint32_t)0),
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
    scan();
    return c;
  }
};
