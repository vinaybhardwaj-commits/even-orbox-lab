// Random runs. usage: sim <first seed> <runs> [options: nocut nolate nonoise norestart realboot] ; sim trace <seed> [type] [realboot]
#include "actions.h"
static bool noCut = false, noLate = false, noNoise = false, noRestart = false;
static std::vector<Action> randomRun(uint32_t seed) {
  std::mt19937 r(seed); auto n = [&](int k) { return (int)(r() % (uint32_t)k); };
  std::vector<Action> l; int len = 4 + n(28);
  for (int i = 0; i < len; i++) {
    int x = n(100);
    if (x < 26) l.push_back({A_STORE, n(4), n(3) ? 0 : n(4), 0});
    else if (x < 38) l.push_back({A_UNDO, n(2), 0, 0});
    else if (x < 52) l.push_back({A_ROW, n(8), n(4), 0});
    else if (x < 63) l.push_back({A_WAIT, n(20) ? n(6) : 6, 0, 0});
    else if (x < 71) l.push_back({A_LINK, n(5), 0, 0});
    else if (x < 77) l.push_back({A_CASE, n(4), 0, 0});
    else if (x < 82) l.push_back({A_SIGN, 1 + n(3), n(2), 0});
    else if (x < 91) { int lat = n(3) ? n(2) : n(6); if (noLate && lat > 2) lat = 2; l.push_back({A_SERVER, n(B_KINDS), 1 + (n(4) ? n(4) : n(14)), lat + (n(3) ? 0 : 8)}); }
    else if (x < 94) { if (!noCut) l.push_back({A_CUT, n(7), 0, 0}); }
    else if (x < 96) { if (!noRestart) l.push_back({A_RESTART, n(3) ? 5 : 900, 0, 0}); }
    else if (!noNoise) l.push_back({A_NOISE, n(7), n(24), 0});
  }
  return l;
}
int main(int argc, char **argv) {
  if (argc < 3) return 2;
  bool trace = !strcmp(argv[1], "trace");
  for (int i = 3; i < argc; i++) { std::string o = argv[i]; noCut |= o == "nocut"; noLate |= o == "nolate"; noNoise |= o == "nonoise"; noRestart |= o == "norestart"; if (o == "realboot") bootRealMenu = true; }
  if (trace) {
    std::vector<Action> l = randomRun((uint32_t)atol(argv[2])); std::string type = argc > 3 ? argv[3] : "";
    if (type.size() > 9) l = shorten(l, type);
    std::vector<std::string> t; traceTo = &t; runActions(l);
    for (auto &x : t) puts(x.c_str());
    for (auto &f : found) printf("FOUND %s: %s\n", f.first.c_str(), f.second.c_str());
    return 0;
  }
  uint32_t first = (uint32_t)atol(argv[1]), runs = (uint32_t)atol(argv[2]);
  std::map<std::string, int> count; std::map<std::string, std::vector<Action>> best; std::map<std::string, uint32_t> bestSeed;
  long nPress = 0, nUndone = 0, nStored = 0, nHeld = 0, nRef = 0, nOther = 0, nUnk = 0, nCut = 0, nDemo = 0, nTold = 0, bad = 0;
  for (uint32_t s = first; s < first + runs; s++) {
    std::vector<Action> l = randomRun(s);
    runActions(l);
    for (auto &p : presses) { nPress++; nUndone += p.undone; nCut += !p.confirmed; }
    nStored += srv.rec.size(); nRef += srv.undoRefused.size(); nOther += openedOther; nUnk += srv.unknownUndo; nDemo += refusedDemo; nTold += notUndoneShown.size();
    for (auto &d : ns.done) nHeld += d.status == 3 && !d.undone;
    bool hard = false;
    for (auto &x : found) { count[x.first]++; if (x.first[0] != '(') hard = true; if (!best.count(x.first) || l.size() < best[x.first].size()) { best[x.first] = l; bestSeed[x.first] = s; } }
    bad += hard;
  }
  printf("runs %u (seeds %u to %u): presses %ld (undone %ld, cut while storing %ld), stored %ld, held at the end %ld, practice-menu presses %ld, undos refused %ld, \"Not undone\" shown for %ld, undo of an unknown entry %ld, another row opened than aimed at %ld\n", runs, first, first + runs - 1, nPress, nUndone, nCut, nStored, nHeld, nDemo, nRef, nTold, nUnk, nOther);
  printf("runs with a violation: %ld\n", bad);
  for (auto &c : count) printf("  %6d x %s\n", c.second, c.first.c_str());
  for (auto &b : best) {
    std::vector<Action> l = shorten(b.second, b.first); runActions(l);
    printf("\n%s: %s\n  shortest (from seed %u):\n", b.first.c_str(), found[b.first].c_str(), bestSeed[b.first]);
    for (auto &x : l) printf("    - %s\n", show(x).c_str());
  }
  return bad ? 1 : 0;
}
