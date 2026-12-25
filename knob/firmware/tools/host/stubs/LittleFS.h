// Fake flash for host tests: files in memory. Every change (open for writing, close of a written file, rename, remove, NVS write) is counted, so a test
// can cut the power after any one of them, fill the flash, or make a write come out short.
#pragma once
#include <Arduino.h>
#include <map>
#include <memory>
#include <set>
#include <vector>

struct FakeFlash {
  std::map<std::string, std::string> files;
  std::set<std::string> dirs;
  long changes = 0;
  long powerAt = -1;                       // the power is gone once `changes` reaches this (-1: never)
  std::vector<std::string> journal;        // one line per change
  bool full = false;                       // a written file takes nothing
  bool shortWrite = false;                 // write() stores and reports half
  bool closeCuts = false;                  // write() reports all, the file is short after close
  bool renameFails = false, removeFails = false, openFails = false;
  std::string unremovable;                 // this one path cannot be removed
  bool change(const std::string &what) {
    if (powerAt >= 0 && changes >= powerAt) return false;
    changes++; journal.push_back(what); return true;
  }
};
static inline FakeFlash flash;

struct FileState {
  std::string path, data;
  size_t pos = 0;
  bool writing = false, open = true, dir = false;
  std::vector<std::string> names; size_t at = 0;
  void close() {
    if (!open) return;
    open = false;
    if (writing && flash.change("write " + path)) flash.files[path] = flash.closeCuts ? data.substr(0, data.size() / 2) : data;
  }
  ~FileState() { close(); }
};

class File : public Print {
  std::shared_ptr<FileState> s;
 public:
  File() {}
  explicit File(std::shared_ptr<FileState> x) : s(x) {}
  explicit operator bool() const { return (bool)s; }
  using Print::write;
  size_t write(const uint8_t *p, size_t n) override {
    if (!s || !s->writing || flash.full) return 0;
    if (flash.shortWrite) n /= 2;
    s->data.append((const char *)p, n); return n;
  }
  int read() { if (!s || s->pos >= s->data.size()) return -1; return (unsigned char)s->data[s->pos++]; }
  size_t readBytes(char *b, size_t n) { size_t k = 0; while (k < n) { int c = read(); if (c < 0) break; b[k++] = (char)c; } return k; }
  String readString() { if (!s) return String(); std::string r = s->data.substr(std::min(s->pos, s->data.size())); s->pos = s->data.size(); return String(r); }
  size_t size() const { return s ? s->data.size() : 0; }
  bool seek(size_t p) { if (!s) return false; s->pos = p; return true; }
  void close() { if (s) s->close(); }
  const char *name() const { if (!s) return ""; size_t k = s->path.rfind('/'); return s->path.c_str() + (k == std::string::npos ? 0 : k + 1); }
  File openNextFile();
};

struct FakeFS {
  bool begin(bool) { return true; }
  bool mkdir(const String &p) { if (!flash.change(std::string("mkdir ") + p.c_str())) return false; flash.dirs.insert(p.c_str()); return true; }
  bool exists(const String &p) { return flash.files.count(p.c_str()) || flash.dirs.count(p.c_str()); }
  File open(const String &path, const char *mode = "r") {
    std::string p = path.c_str();
    auto st = std::make_shared<FileState>(); st->path = p;
    if (flash.dirs.count(p)) {
      st->dir = true;
      for (auto &f : flash.files) if (f.first.compare(0, p.size() + 1, p + "/") == 0) st->names.push_back(f.first);
      return File(st);
    }
    if (mode[0] == 'r') { auto f = flash.files.find(p); if (f == flash.files.end()) { st->open = false; return File(); } st->data = f->second; return File(st); }
    if (flash.openFails) { st->open = false; return File(); }
    st->writing = true;
    if (mode[0] == 'a') { auto f = flash.files.find(p); if (f != flash.files.end()) st->data = f->second; }
    else { if (!flash.change("truncate " + p)) { st->open = false; return File(); } flash.files[p] = ""; }
    return File(st);
  }
  bool rename(const String &from, const String &to) {
    auto f = flash.files.find(from.c_str());
    if (f == flash.files.end() || flash.renameFails || !flash.change(std::string("rename ") + from.c_str() + " " + to.c_str())) return false;
    std::string data = f->second; flash.files.erase(f); flash.files[to.c_str()] = data; return true;
  }
  bool remove(const String &p) {
    if (!flash.files.count(p.c_str()) || flash.removeFails || flash.unremovable == p.c_str() || !flash.change(std::string("remove ") + p.c_str())) return false;
    flash.files.erase(p.c_str()); return true;
  }
};
static inline FakeFS LittleFS;
inline File File::openNextFile() {
  if (!s || !s->dir || s->at >= s->names.size()) return File();
  return LittleFS.open(String(s->names[s->at++]), "r");
}
