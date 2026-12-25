// Round 2, random runs. usage: sim random <first seed> <runs> [nocut noversions noclock realboot]
//                              sim everycut <first seed> <scenarios> [...]   each scenario again with a power cut at every single flash change
//                              sim trace <seed> [violation] [...]
#include "actions.h"
#include "orders.h"
static bool cuts = true, versions = true, clocks = true, poison = false, flashBad = false, longer = false, realOnly = false;
struct Total { long runs = 0, press = 0, undone = 0, cut = 0, stored = 0, held = 0, demo = 0, cancelNo = 0, unknown = 0, other = 0, bad = 0, late = 0; int64_t wait = 0, clock = 0; } tot;
static std::map<std::string, long> count; static std::map<std::string, std::vector<Action>> best; static std::map<std::string, uint32_t> bestSeed; static std::map<std::string, long> bestCut;
static void tally(uint32_t s, const std::vector<Action> &l, long cutAt) {
  tot.runs++;
  for (auto &p : presses) { tot.press++; tot.undone += p.undone; tot.cut += !p.confirmed; }
  tot.stored += srv.rec.size(); for (auto &u : srv.undoRefused) tot.cancelNo += u.second; tot.unknown += srv.unknownUndo; tot.other += openedOther; tot.demo += refusedDemo;
  for (auto &d : ns.done) tot.held += d.status == 3 && !d.undone;
  bool hard = false;
  static FILE *seedLog = getenv("SEEDS") ? fopen(getenv("SEEDS"), "w") : nullptr;
  if (seedLog) for (auto &x : found) fprintf(seedLog, "%u\t%ld\t%s\t%s\n", s, cutAt, x.first.c_str(), x.second.c_str());
  for (auto &x : found) { count[x.first]++; if (x.first[0] != '(') hard = true; if (!best.count(x.first) || l.size() < best[x.first].size()) { best[x.first] = l; bestSeed[x.first] = s; bestCut[x.first] = cutAt; } }
  tot.bad += hard;
}
int main(int argc, char **argv) {
  if (argc == 2 && std::string(argv[1]) == "orders") {
    std::vector<std::vector<Action>> all = fixedOrders();
    for (size_t k = 0; k < all.size(); k++) {   // each as it is, then with a power cut at every flash change
      runActions(all[k]); tally((uint32_t)k, all[k], -1);
      long m = changesInActions; for (long c = 0; c < m; c++) { runActions(all[k], c); tally((uint32_t)k, all[k], c); }
    }
    printf("orders: runs %ld, with a violation: %ld\n", tot.runs, tot.bad);
    for (auto &c : count) printf("  %6ld x %s\n", c.second, c.first.c_str());
    return tot.bad ? 1 : 0;
  }
  if (argc < 3) return 2;
  std::string mode = argv[1];
  for (int i = 3; i < argc; i++) { std::string o = argv[i]; if (o == "nocut") cuts = false; if (o == "noversions") versions = false; if (o == "noclock") clocks = false; if (o == "realboot") bootRealMenu = true; if (o == "poison") poison = true; if (o == "flash") flashBad = true; if (o == "long") longer = true; if (o == "real") realOnly = true; }
  if (mode == "trace") {
    std::vector<Action> l = randomRun((uint32_t)atol(argv[2]), cuts, versions, clocks, poison, flashBad, longer, realOnly); std::string type = argc > 3 ? argv[3] : "";
    if (type.size() > 10) l = shorten(l, type);
    std::vector<std::string> t; traceTo = &t; runActions(l);
    for (auto &x : t) puts(x.c_str());
    for (auto &f : found) printf("FOUND %s: %s\n", f.first.c_str(), f.second.c_str());
    return 0;
  }
  if (mode == "short") {   // sim short "<violation>" <seed> <seed> ...
    std::map<std::string, std::pair<int, uint32_t>> kinds;
    for (int i = 3; i < argc; i++) if (atol(argv[i]) > 0) { std::vector<Action> l = shorten(randomRun((uint32_t)atol(argv[i]), cuts, versions, clocks, poison, flashBad, longer, realOnly), argv[2]); std::string k; for (auto &x : l) k += "      - " + show(x) + "\n"; auto &e = kinds[k]; e.first++; e.second = (uint32_t)atol(argv[i]); }
    for (auto &k : kinds) printf("%d x (seed %u)\n%s", k.second.first, k.second.second, k.first.c_str());
    return 0;
  }
  uint32_t first = (uint32_t)atol(argv[2]), n = argc > 3 ? (uint32_t)atol(argv[3]) : 1000;
  long flashChanges = 0;
  for (uint32_t s = first; s < first + n; s++) {
    std::vector<Action> l = randomRun(s, cuts && mode == "random", versions, clocks, poison, flashBad, longer, realOnly);
    runActions(l); tally(s, l, -1);
    if (mode == "everycut") { long m = changesInActions; flashChanges += m; for (long c = 0; c < m; c++) { runActions(l, c); tally(s, l, c); } }
  }
  printf("%s: runs %ld (seeds %u to %u%s): presses %ld (cancelled %ld, power cut while storing %ld), stored %ld, held at the end %ld, practice-menu presses %ld, cancels refused %ld, cancels of an unknown entry %ld, another row opened than aimed at %ld\n", mode.c_str(), tot.runs, first, first + n - 1, mode == "everycut" ? (", " + std::to_string(flashChanges) + " cuts").c_str() : "", tot.press, tot.undone, tot.cut, tot.stored, tot.held, tot.demo, tot.cancelNo, tot.unknown, tot.other);
  printf("longest wait of a new dose behind entries that had failed before: %.1f s (entry %s); largest clock error after a correction: %lld ms\n", worstWait / 1000.0, worstWaitOf.c_str(), (long long)worstClock);
  printf("held entries sent while the server was an old one: %ld\n", heldToOld);
  printf("runs with a violation: %ld\n", tot.bad);
  for (auto &c : count) printf("  %6ld x %s\n", c.second, c.first.c_str());
  if (getenv("NOSHORT")) return tot.bad ? 1 : 0;
  for (auto &b : best) {
    std::vector<Action> l = shorten(b.second, b.first, bestCut[b.first]); if (bestCut[b.first] < 0) runActions(l); else { runActions(l); long m = changesInActions; for (long c = 0; c < m; c++) { runActions(l, c); if (found.count(b.first)) { printf("  (cut at change %ld)", c); break; } } }
    printf("\n%s: %s\n  shortest (from seed %u):\n", b.first.c_str(), found[b.first].c_str(), bestSeed[b.first]);
    for (auto &x : l) printf("    - %s\n", show(x).c_str());
  }
  return tot.bad ? 1 : 0;
}
