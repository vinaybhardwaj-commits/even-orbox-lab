// Review stub, round 2 (own, not tools/host/stubs). Flash as a map of files. Every change is one step: open "w" truncates (or makes) the file at once,
// the content lands at close, rename and remove are one step each. `cutAfter` = n: n more changes land, the next one throws PowerCut.
#pragma once
#include <Arduino.h>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>
struct PowerCut {};
struct ReviewFlash {
  std::map<std::string, std::string> files;
  std::set<std::string> dirs;
  long cutAfter = -1; bool on = true;
  bool full = false;                    // no room: a write lands nothing
  bool failRename = false;
  std::set<std::string> cannotRemove;   // these files cannot be removed
  std::set<std::string> refusedRemoves; // a removal of these failed at least once (for classify.cpp)
  std::string lastStep, cutBefore;      // the change before a power cut, and the one it prevented
  long opens = 0, changes = 0;          // counters: files opened for reading, changes
  std::map<std::string, long> kinds;
  std::vector<std::string> *trace = nullptr;
  void step(const std::string &what) {
    if (!on) throw PowerCut();
    if (cutAfter == 0) { cutBefore = what; on = false; if (trace) trace->push_back("      ** power cut before: " + what); throw PowerCut(); }
    if (cutAfter > 0) cutAfter--;
    lastStep = what; changes++; kinds[what.substr(0, what.find(' '))]++;
    if (trace) trace->push_back("      flash: " + what);
  }
};
static ReviewFlash flash;
class File {
  struct Impl {
    std::string path, base, data; size_t pos = 0; bool writing = false, isDir = false, open = true; std::vector<std::string> list; size_t at = 0;
    ~Impl() { if (open && writing && flash.on && !flash.full) flash.files[path] = data; }
  };
  std::shared_ptr<Impl> p;
 public:
  static File make(const std::string &path, bool writing, const std::string &data) { File f; f.p = std::make_shared<Impl>(); f.p->path = path; f.p->base = path.substr(path.rfind('/') + 1); f.p->data = data; f.p->writing = writing; return f; }
  static File dir(const std::string &path) { File f = make(path, false, ""); f.p->isDir = true; for (auto &kv : flash.files) if (kv.first.compare(0, path.size() + 1, path + "/") == 0) f.p->list.push_back(kv.first); return f; }
  explicit operator bool() const { return p && p->open; }
  int read() { return p && p->pos < p->data.size() ? (unsigned char)p->data[p->pos++] : -1; }
  size_t readBytes(char *b, size_t n) { size_t k = 0; for (; k < n; k++) { int c = read(); if (c < 0) break; b[k] = (char)c; } return k; }
  String readString() { String r(p->data.substr(p->pos)); p->pos = p->data.size(); return r; }
  size_t write(uint8_t c) { if (flash.full) return 0; p->data += (char)c; return 1; }
  size_t write(const uint8_t *b, size_t n) { if (flash.full) return 0; p->data.append((const char *)b, n); return n; }
  void print(const String &s) { if (!flash.full) p->data += s.c_str(); }
  void printf(const char *f, ...) __attribute__((format(printf, 2, 3))) { va_list a; va_start(a, f); char b[1024]; vsnprintf(b, sizeof b, f, a); va_end(a); if (!flash.full) p->data += b; }
  size_t size() const { return p->data.size(); }
  void seek(size_t at) { p->pos = std::min(at, p->data.size()); }
  const char *name() const { return p->base.c_str(); }
  File openNextFile() { if (!p || p->at >= p->list.size()) return File(); std::string k = p->list[p->at++]; flash.opens++; return make(k, false, flash.files[k]); }
  void close() {
    if (!p || !p->open) return;
    p->open = false;
    if (p->writing) { flash.step("close (content lands) " + p->path); if (!flash.full) flash.files[p->path] = p->data; }
  }
};
struct ReviewLittleFS {
  bool begin(bool = false) { return true; }
  bool exists(const String &path) { return flash.files.count(path.c_str()) || flash.dirs.count(path.c_str()); }
  bool mkdir(const String &path) { flash.step("mkdir"); flash.dirs.insert(path.c_str()); return true; }
  bool remove(const String &path) { if (flash.files.count(path.c_str()) && flash.cannotRemove.count(path.c_str())) flash.refusedRemoves.insert(path.c_str()); if (!flash.files.count(path.c_str()) || flash.cannotRemove.count(path.c_str())) return false; flash.step(std::string("remove ") + path.c_str()); flash.files.erase(path.c_str()); return true; }
  bool rename(const char *from, const char *to) { if (!flash.files.count(from) || flash.failRename) return false; flash.step(std::string("rename to ") + to); flash.files[to] = flash.files[from]; flash.files.erase(from); return true; }
  File open(const String &path, const char *mode = "r") {
    std::string k = path.c_str();
    if (mode[0] == 'r') { if (flash.dirs.count(k)) return File::dir(k); if (!flash.files.count(k)) return File(); flash.opens++; return File::make(k, false, flash.files[k]); }
    std::string start;
    if (mode[0] == 'a' && flash.files.count(k)) start = flash.files[k];
    else { flash.step("open \"" + std::string(mode) + "\" (truncates) " + k); flash.files[k] = ""; }
    return File::make(k, true, start);
  }
  size_t totalBytes() { return 0x9E0000; }
  size_t usedBytes() { return 0; }
};
static ReviewLittleFS LittleFS;
