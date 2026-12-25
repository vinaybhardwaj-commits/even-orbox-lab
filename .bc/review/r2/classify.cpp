// Third look (773c570): why does each run of `random <first> <runs> real flash` end with a violation? The mechanism is seen by the simulation itself, not guessed from
// the kind of the violation. usage: classify <first seed> <runs> [flash] [realboot]
#include "actions.h"
static std::set<uint32_t> cancelLost, markFailed, markOdd, cutBetween; static bool hadHeld(uint32_t s, bool put) { static std::set<uint32_t> h; if (put) { h.insert(s); return true; } if (s == 0xFFFFFFFF) { h.clear(); return true; } return h.count(s); }
static std::set<uint32_t> cancelsOnFlash() { std::set<uint32_t> r; auto f = flash.files.find("/undos.json"); if (f == flash.files.end()) return r; JsonDocument d; if (deserializeJson(d, f->second)) return r; for (JsonObject x : d.as<JsonArray>()) r.insert(x["seq"] | (uint32_t)0); return r; }
static uint32_t numberOf(const std::string &step) { size_t a = step.find("/q/"); return a == std::string::npos ? 0 : (uint32_t)atol(step.c_str() + a + 3); }
static void powerLoss() {
  std::set<uint32_t> f = cancelsOnFlash(); for (auto &c : net::cancels) if (!f.count(c.seq)) cancelLost.insert(c.seq);          // the cancel was in RAM only
  if (!flash.on) for (uint32_t s : f) if (!flash.files.count(Queue::path(s).c_str()) && !srv.rec.count(s)) cutBetween.insert(s);   // its entry is deleted, its cancel is not dropped yet
}
static void loopHook() { for (auto &h : net::book.held_) if (!hadHeld(h.seq, false)) { hadHeld(h.seq, true); JsonDocument d; auto f = flash.files.find(Queue::path(h.seq).c_str()); if (f != flash.files.end() && !deserializeJson(d, f->second) && !(d["held"] | false)) (flash.full || flash.failRename ? markFailed : markOdd).insert(h.seq); } }
static uint32_t firstNumber(const std::string &t) { size_t i = t.find_first_of("0123456789"); return i == std::string::npos ? 0 : (uint32_t)atol(t.c_str() + i); }
/** classify cuts < file: lines "seed cut" of `everycut ... real` runs that said SHOWN AS SAVED: was it the cut between the delete and the drop of the cancel? */
static int cutsMode() { atPowerLoss = powerLoss; long n = 0, yes = 0; unsigned s; long c; while (scanf("%u %ld", &s, &c) == 2) { cutBetween.clear(); runActions(randomRun(s, false, true, true, false, false, false, true), c); n++; bool ok = false; for (auto &x : found) if (x.first.compare(0, 8, "SHOWN AS") == 0) ok = cutBetween.count(firstNumber(x.second)); yes += ok; } printf("%ld runs, %ld of them the cut between the delete and the drop of the cancel\n", n, yes); return 0; }
int main(int argc, char **argv) {
  if (argc == 2) return cutsMode();
  uint32_t first = (uint32_t)atol(argv[1]), n = (uint32_t)atol(argv[2]); bool fl = false; for (int i = 3; i < argc; i++) { if (std::string(argv[i]) == "flash") fl = true; if (std::string(argv[i]) == "realboot") bootRealMenu = true; }
  atPowerLoss = powerLoss; eachLoop = loopHook; std::map<std::string, std::pair<long, std::string>> why; long bad = 0; std::map<std::string, long> after;
  for (uint32_t s = first; s < first + n; s++) {
    cancelLost.clear(); markFailed.clear(); markOdd.clear(); cutBetween.clear(); hadHeld(0xFFFFFFFF, false);
    runActions(randomRun(s, true, true, true, false, fl, false, true)); bool hard = false; std::map<std::string, std::string> was = found;
    for (auto &x : was) if (x.first[0] != '(') {
      hard = true; uint32_t q = firstNumber(x.second); std::string w = "NOT EXPLAINED: " + x.second;
      if (x.first.compare(0, 9, "CANCELLED") == 0 && cancelLost.count(q)) w = "the cancel was only in RAM (the flash took no writes) when the power went";
      else if (x.first.compare(0, 9, "CANCELLED") == 0 && flash.refusedRemoves.count(Queue::path(q).c_str())) w = "stored and cancelled; its file could not be deleted (Book::stored)";
      else if (x.first.compare(0, 10, "STORED AND") == 0 && flash.refusedRemoves.count(Queue::path(q).c_str())) w = "stored; its file could not be deleted (Book::stored), it stays until a restart";
      else if (x.first.compare(0, 5, "LIST,") == 0 && markFailed.count(q)) w = "refused while the flash took no writes: held in RAM, the mark is not in the file";
      else if (x.first.compare(0, 8, "SHOWN AS") == 0 && cutBetween.count(q)) w = "power cut between the delete of a refused, cancelled entry and the drop of its cancel";
      else if (x.first.compare(0, 5, "LIST,") == 0 && flash.refusedRemoves.count(Queue::path(q).c_str())) w = "cancelled and refused; its file could not be deleted: tried again with the next refusal";
      else if (x.first.compare(0, 5, "CLOCK") == 0) w = "clock: " + x.second;
      auto &e = why[x.first + "  <-  " + (w.compare(0, 6, "clock:") == 0 ? "clock (see the example)" : w.compare(0, 3, "NOT") == 0 ? "NOT EXPLAINED" : w)]; if (!e.first++) e.second = "seed " + std::to_string(s) + ": " + x.second;
    }
    bad += hard;
    if (hard) { found.clear(); std::string a = agree(); if (!a.empty()) after["LIST, FLASH AND BOOK DO NOT AGREE"]++; judgePresses("at the very end"); for (auto &x : found) if (x.first[0] != '(') after[x.first]++; }   // after the last restart with a flash that works
  }
  printf("%u runs, %ld with a violation\n", n, bad); for (auto &w : why) printf("  %5ld x %s\n            e.g. %s\n", w.second.first, w.first.c_str(), w.second.second.c_str());
  printf("still wrong in these runs after the last restart with a good flash:\n"); if (after.empty()) printf("  nothing\n"); for (auto &a : after) printf("  %5ld x %s\n", a.second, a.first.c_str());
}
