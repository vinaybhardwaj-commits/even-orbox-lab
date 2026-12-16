// K1 cursor message: the pure part. No Arduino headers, so tools/host tests it with g++.
// Cur is the knob's navigation cursor; buildJson() writes the `cursor` message; Tracker decides when to send (coalesce 100 ms, keep-alive 5 s off Home).
// Cursors are never queued, never stored: the caller posts the JSON into one "latest" slot and the ws task sends it if the socket is up.
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <math.h>
#include <stdlib.h>
#include <string>
#include <vector>

namespace cursor {

struct Cur {
  std::string screen = "home";          // home | list | confirm | offset | saved | no_case
  bool hasSection = false; std::string section;
  std::vector<std::string> path;
  bool hasItem = false; std::string item;
  bool hasValue = false; double value = 0;
  bool hasUnit = false; std::string unit;
  int offsetMin = 0;
  bool operator==(const Cur &o) const {
    return screen == o.screen && hasSection == o.hasSection && section == o.section && path == o.path && hasItem == o.hasItem && item == o.item &&
           hasValue == o.hasValue && value == o.value && hasUnit == o.hasUnit && unit == o.unit && offsetMin == o.offsetMin;
  }
};

static inline void jstr(std::string &o, const std::string &s) {
  o += '"';
  for (unsigned char c : s) {
    if (c == '"') o += "\\\""; else if (c == '\\') o += "\\\\";
    else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); o += b; }
    else o += (char)c;
  }
  o += '"';
}
static inline void jnum(std::string &o, double v) {
  char b[40];
  if (v == floor(v) && fabs(v) < 1e15) { snprintf(b, sizeof b, "%lld", (long long)v); o += b; return; }
  for (int p = 15; p <= 17; p++) { snprintf(b, sizeof b, "%.*g", p, v); if (strtod(b, nullptr) == v) break; }   // shortest text that reads back as exactly the menu's double (the app compares with ==)
  o += b;
}

/** {"type":"cursor","seq":N,"caseId":"...","cursor":{"seq":N,"screen":...,"section":...,"path":[...],"item":...,"value":...,"unit":...,"offsetMin":N}} */
static inline std::string buildJson(uint64_t seq, const std::string &caseId, const Cur &c) {
  std::string o = "{\"type\":\"cursor\",\"seq\":" + std::to_string((unsigned long long)seq) + ",\"caseId\":";
  if (c.screen == "no_case") o += "null"; else jstr(o, caseId);   // no active case: caseId null (the app takes null only with no_case; a stale id would get 409)
  o += ",\"cursor\":{\"seq\":" + std::to_string((unsigned long long)seq) + ",\"screen\":"; jstr(o, c.screen);
  o += ",\"section\":"; if (c.hasSection) jstr(o, c.section); else o += "null";
  o += ",\"path\":[";
  for (size_t i = 0; i < c.path.size(); i++) { if (i) o += ','; jstr(o, c.path[i]); }
  o += "],\"item\":"; if (c.hasItem) jstr(o, c.item); else o += "null";
  o += ",\"value\":"; if (c.hasValue) jnum(o, c.value); else o += "null";
  o += ",\"unit\":"; if (c.hasUnit) jstr(o, c.unit); else o += "null";
  o += ",\"offsetMin\":" + std::to_string(c.offsetMin) + "}}";
  return o;
}

/** A case id the gateway can act on: not empty, not the baked demo menu ("demo:..." is never sent). */
static inline bool eligibleCase(const std::string &caseId) { return !caseId.empty() && caseId.compare(0, 5, "demo:") != 0; }

/** When to send. Call observe() every loop with the current cursor; if due(now), build with nextSeq(), post, and on success call commit(now).
 *  If the post fails (or the socket is down) nothing is kept for resend: drop() while down; on the next link-up the current cursor goes out once. */
struct Tracker {
  static const uint32_t COALESCE_MS = 100, KEEPALIVE_MS = 5000;
  Cur cur; bool have = false, dirty = false, everSent = false, resync = false;
  uint32_t lastSent = 0; uint64_t seq = 0;   // seq: unix ms at the send (or last+1), so it keeps rising across reboots
  void observe(const Cur &c) { if (!have || !(c == cur)) { cur = c; have = true; dirty = true; } }
  void drop() { dirty = false; resync = true; }                                   // socket down: forget the pending send, resend the current state when it is back
  void up() { if (resync) { resync = false; if (have) dirty = true; } }
  bool due(uint32_t now) const {
    if (!have) return false;
    if (dirty && (!everSent || (uint32_t)(now - lastSent) >= COALESCE_MS)) return true;
    if (everSent && cur.screen != "home" && (uint32_t)(now - lastSent) >= KEEPALIVE_MS) return true;
    return false;
  }
  uint64_t nextSeq(uint64_t floor = 0) const { return seq + 1 > floor ? seq + 1 : floor; }
  void commit(uint32_t now, uint64_t used) { seq = used; lastSent = now; everSent = true; dirty = false; }
};

}  // namespace cursor
