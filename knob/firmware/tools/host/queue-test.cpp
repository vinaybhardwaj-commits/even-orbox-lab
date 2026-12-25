// Host test for knob/queue.h: the entry files and the number counter.
#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>
#include "../../knob/queue.h"
#include "check.h"

static Queue Q;
static void fresh() { flash = FakeFlash(); nvs.clear(); Q = Queue(); Q.begin(); }
static std::string file(uint32_t s) { auto f = flash.files.find(Queue::path(s).c_str()); return f == flash.files.end() ? std::string("<none>") : f->second; }
static bool push(uint32_t s, const char *line = "Fentanyl 100 mcg") { return Q.push(s, "c1", "{\"a\":1}", line, 5, 1234, 1000, "OT 3"); }

int main() {
  fresh();
  check(push(7) && Q.has(7) && Q.length() == 1, "push");
  JsonDocument d;
  check(Q.get(7, d) && String((const char *)(d["label"] | "")) == "OT 3" && d["off"] == 5 && d["t_ms"] == 1000, "what was pushed comes back");
  check(!flash.files.count("/q.tmp"), "no temporary file is left");
  push(3); std::vector<uint32_t> v; Q.seqs(v);
  check(v.size() == 2 && v[0] == 3 && v[1] == 7, "numbers ascending");

  struct Fault { const char *what; bool FakeFlash::*flag; };
  for (Fault f : {Fault{"the flash is full", &FakeFlash::full}, Fault{"a short write", &FakeFlash::shortWrite}, Fault{"the file is short after close", &FakeFlash::closeCuts},
                  Fault{"the rename fails", &FakeFlash::renameFails}, Fault{"the open fails", &FakeFlash::openFails}}) {
    fresh(); push(1); std::string was = file(1);
    flash.*(f.flag) = true;
    bool a = push(2); JsonDocument n; n["seq"] = 1; n["held"] = true; bool b = Q.put(1, n);
    check(!a && !b, std::string(f.what) + ": push and put say no");
    check(!Q.has(2) && file(1) == was && Q.length() == 1 && !flash.files.count("/q.tmp"), std::string(f.what) + ": the old entry stays whole, no new one, no temporary file");
  }

  {  // the power goes at every change of a rewrite
    bool whole = true; int cuts = 0;
    for (int k = 0; k < 8; k++) {
      fresh(); push(1); std::string was = file(1);
      JsonDocument n; Q.get(1, n); n["held"] = true; n["why"] = "case_closed"; std::string now; serializeJson(n, now);
      flash.powerAt = flash.changes + k;
      bool said = Q.put(1, n); cuts++;
      std::string got = file(1);
      whole = whole && (got == was || got == now) && (!said || got == now);
    }
    check(whole && cuts == 8, "a cut at any change of put: the old entry or the new one, and yes only when it is there");
    fresh(); flash.files["/q.tmp"] = "half"; Q = Queue(); Q.begin();
    check(!flash.files.count("/q.tmp") && Q.length() == 0, "a temporary file left by a cut is removed at boot");
  }

  {  // an entry that cannot be removed stays in the list in RAM
    fresh(); push(1); push(2);
    flash.removeFails = true;
    check(!Q.remove(1) && Q.length() == 2, "a failed remove: the entry stays listed");
    flash.removeFails = false;
    check(Q.remove(1) && Q.length() == 1 && !Q.has(1), "remove");
    check(!Q.remove(99) && Q.length() == 1, "remove of nothing");
  }

  {  // the number counter
    fresh();
    check(Q.seq() == 0 && Q.bump() == 1 && Q.bump() == 2, "the counter grows");
    Q = Queue(); Q.begin();
    check(Q.seq() == 2 && Q.bootId == 2, "it survives a restart; the boot number grows");
  }
  return done("queue");
}
