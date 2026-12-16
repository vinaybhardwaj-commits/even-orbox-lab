// Actual side of the Offset differential (see offset-scen.mjs): replays tools/host/offset-scen.txt through nav.h and prints the same lines.
#include <Arduino.h>
#include <ArduinoJson.h>
#include <fstream>
#include <iostream>
#include <sstream>
#include "../../knob/golden.h"
int main() {
  JsonDocument doc; Menu gen, reg;
  if (!golden::loadFixtures(doc, gen, reg)) { fprintf(stderr, "cannot load fixtures\n"); return 1; }
  std::ifstream f("offset-scen.txt"); std::string line;
  while (std::getline(f, line)) {
    size_t tab = line.find('\t'); std::string name = line.substr(0, tab), words = line.substr(tab + 1);
    nav::State st = nav::initial(&gen, 330, 0); nav::Effect eff; bool got = false;
    std::istringstream ws(words); std::string w;
    while (ws >> w) { nav::Effect e = nav::step(st, golden::parseWord(w.c_str()), golden::NOW); if (e.kind == nav::Effect::STORE) { eff = e; got = true; } }
    if (got) printf("%s\t%d\t%s\t%s\n", name.c_str(), eff.t_offset_min, eff.line.c_str(), eff.body.c_str()); else printf("%s\tnone\n", name.c_str());
  }
  return 0;
}
