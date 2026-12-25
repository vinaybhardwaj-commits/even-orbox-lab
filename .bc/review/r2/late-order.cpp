// Third look: a fixed order that sees a late answer credited to the entry in flight. For tools/host/sim/orders.h.
#include "actions.h"
int main() {
  std::vector<Action> l = {{A_SERVER, B_NORMAL, 2, 4}, {A_STORE, 0, 0, 0}, {A_STORE, 1, 0, 0}, {A_WAIT, 4, 0, 0}, {A_SIGN, 1, 1, 0}, {A_WAIT, 4, 0, 0}, {A_WAIT, 4, 0, 0}};
  for (auto &x : l) printf("  - %s\n", show(x).c_str());
  std::map<std::string, long> n; long runs = 1; runActions(l); for (auto &f : found) n[f.first + ": " + f.second]++;
  long m = changesInActions; for (long c = 0; c < m; c++) { runActions(l, c); runs++; for (auto &f : found) n[f.first]++; }
  printf("%ld runs\n", runs); for (auto &x : n) printf("  %3ld x %s\n", x.second, x.first.c_str());
}
