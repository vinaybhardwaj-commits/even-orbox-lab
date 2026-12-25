#include "model.h"
#include <iostream>
#include <sstream>
static nav::Effect simStep(nav::State &s, const nav::Input &in, int64_t now) { return nav::step(s, in, now); }
#include "feed-cut.inc"
int main() {
  std::string l; long n = 0, yes = 0, diff = 0;
  while (std::getline(std::cin, l)) { std::istringstream i(l); std::string id, act; int64_t now, made; int ans, k; i >> id >> act >> now >> made >> ans >> k; srv.history.clear(); for (int j = 0; j < k; j++) { Change c; i >> c.was >> c.is >> c.at; if (c.was == "-") c.was = ""; if (c.is == "-") c.is = ""; srv.history.push_back(c); }
    srv.activeCase = act == "-" ? "" : act; T = now; srvOff = 0; n++; yes += ans; if (wasActive(id, made) != (bool)ans) { if (!diff++) printf("differs: %s\n", l.c_str()); } }
  printf("%ld questions, %ld answered yes, %ld differ\n", n, yes, diff); return diff != 0;
}
