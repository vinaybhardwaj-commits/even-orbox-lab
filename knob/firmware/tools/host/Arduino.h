// Host shim (g++ on a PC) so knob/nav.h, knob/menu.h and knob/golden.h run without the device: a small Arduino String, Serial, min/max, esp_random.
#pragma once
#define ARDUINOJSON_ENABLE_ARDUINO_STRING 1
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdarg>
#include <cmath>
#include <cstdint>
#include <string>
#include <algorithm>
using std::min; using std::max;
class String {
  std::string s;
 public:
  String() {}
  String(const char *c) : s(c ? c : "") {}
  String(const std::string &x) : s(x) {}
  String(char c) : s(1, c) {}
  String(int v) : s(std::to_string(v)) {}
  String(unsigned v) : s(std::to_string(v)) {}
  String(long v) : s(std::to_string(v)) {}
  String(unsigned long v) : s(std::to_string(v)) {}
  String(long long v) : s(std::to_string(v)) {}
  String(bool v) : s(v ? "1" : "0") {}
  String(double v) { char b[40]; snprintf(b, sizeof b, "%.2f", v); s = b; }
  unsigned length() const { return (unsigned)s.size(); }
  const char *c_str() const { return s.c_str(); }
  char operator[](unsigned i) const { return s[i]; }
  bool concat(const char *c) { s += c; return true; }
  bool concat(const char *c, unsigned n) { s.append(c, n); return true; }
  bool concat(char c) { s += c; return true; }
  bool concat(const String &o) { s += o.s; return true; }
  bool reserve(unsigned) { return true; }
  String &operator+=(const String &o) { s += o.s; return *this; }
  String &operator+=(const char *c) { s += c; return *this; }
  String &operator+=(char c) { s += c; return *this; }
  friend String operator+(const String &a, const String &b) { String r; r.s = a.s + b.s; return r; }
  friend String operator+(const String &a, const char *b) { String r; r.s = a.s + b; return r; }
  friend String operator+(const char *a, const String &b) { String r; r.s = std::string(a) + b.s; return r; }
  friend String operator+(const String &a, int b) { String r; r.s = a.s + std::to_string(b); return r; }
  friend String operator+(const String &a, unsigned b) { String r; r.s = a.s + std::to_string(b); return r; }
  bool operator==(const String &o) const { return s == o.s; }
  bool operator==(const char *c) const { return s == c; }
  bool operator!=(const String &o) const { return s != o.s; }
  bool operator!=(const char *c) const { return s != c; }
  bool operator<(const String &o) const { return s < o.s; }
  bool startsWith(const String &p) const { return s.compare(0, p.s.size(), p.s) == 0; }
  bool endsWith(const String &p) const { return s.size() >= p.s.size() && s.compare(s.size() - p.s.size(), p.s.size(), p.s) == 0; }
  int indexOf(char c) const { auto p = s.find(c); return p == std::string::npos ? -1 : (int)p; }
  int indexOf(const String &o) const { auto p = s.find(o.s); return p == std::string::npos ? -1 : (int)p; }
  String substring(unsigned a) const { return String(s.substr(std::min<size_t>(a, s.size()))); }
  String substring(unsigned a, unsigned b) const { return String(s.substr(std::min<size_t>(a, s.size()), b > a ? b - a : 0)); }
  void replace(const String &a, const String &b) { if (a.s.empty()) return; size_t p = 0; while ((p = s.find(a.s, p)) != std::string::npos) { s.replace(p, a.s.size(), b.s); p += b.s.size(); } }
  void remove(unsigned i, unsigned n = 0xFFFFFFFF) { if (i < s.size()) s.erase(i, n); }
  void trim() { size_t a = s.find_first_not_of(" \t\r\n"); size_t b = s.find_last_not_of(" \t\r\n"); s = a == std::string::npos ? "" : s.substr(a, b - a + 1); }
  long toInt() const { return atol(s.c_str()); }
  double toDouble() const { return atof(s.c_str()); }
  bool equals(const String &o) const { return s == o.s; }
};
/** What a File and Serial share. */
class Print {
 public:
  virtual size_t write(const uint8_t *p, size_t n) = 0;
  size_t write(uint8_t c) { return write(&c, 1); }
  void printf(const char *f, ...) __attribute__((format(printf, 2, 3))) {
    va_list a; va_start(a, f); va_list b; va_copy(b, a);
    int n = vsnprintf(nullptr, 0, f, a); va_end(a);
    std::string t((size_t)(n > 0 ? n : 0) + 1, 0); vsnprintf(&t[0], t.size(), f, b); va_end(b);
    write((const uint8_t *)t.data(), (size_t)(n > 0 ? n : 0));
  }
  void print(const char *t) { write((const uint8_t *)t, strlen(t)); }
  void print(const String &t) { print(t.c_str()); }
  void println(const char *t = "") { print(t); print("\n"); }
  void println(const String &t) { println(t.c_str()); }
};
/** Serial goes to stdout, or into `capture` when a test sets it. */
struct SerialT : public Print {
  std::string *capture = nullptr;
  size_t write(const uint8_t *p, size_t n) override { if (capture) capture->append((const char *)p, n); else fwrite(p, 1, n, stdout); return n; }
};
static SerialT Serial;
static inline uint32_t esp_random() { return (uint32_t)rand(); }
static inline uint32_t hostMillis = 0;   // the clock a test sets
static inline uint32_t millis() { return hostMillis; }
