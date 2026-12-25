// Round 2, task 4: going back to older firmware and forward again with the same flash. The same source is built with three firmware folders; the state of the
// flash, the counter and the server goes from one programme to the next in a file.
//   compat2 make <file>     (new firmware) makes the state: held, waiting, undone while it waits, cancel that waits, refused cancel
//   compat2 run <file> <minutes> [offline]    starts this firmware with the state, linked, for some minutes; prints what the server and the flash hold
#include "model.h"
#include <fstream>
#include <sstream>
#ifndef OLDFW
#include "actions-lite-c.h"
#endif
static nav::Effect simStep(nav::State &s, const nav::Input &in, int64_t now) { return nav::step(s, in, now); }
#include "feed-cut.inc"
static void iter(uint32_t dt) { T += dt; hostMillis = millisAtBoot + (uint32_t)(T - bootT); wsTaskStep(); nav::Input t; t.type = nav::Input::TICK; nav::step(ns, t, nowMs()); net::tick(); serialText.clear(); }
static void go(int64_t ms) { for (int64_t e = T + ms; T < e;) iter(50); }
static std::string hex(const std::string &s) { std::string o; char b[3]; for (unsigned char c : s) { snprintf(b, 3, "%02x", c); o += b; } return o.empty() ? "-" : o; }
static std::string unhex(const std::string &s) { std::string o; if (s == "-") return o; for (size_t i = 0; i + 1 < s.size(); i += 2) o += (char)strtol(s.substr(i, 2).c_str(), nullptr, 16); return o; }
static void save(const char *f) {
  std::ofstream o(f); o << "T " << T << "\n"; for (auto &x : flash.files) o << "F " << hex(x.first) << " " << hex(x.second) << "\n"; for (auto &x : flash.dirs) o << "D " << hex(x) << "\n"; for (auto &x : nvs) o << "N " << hex(x.first) << " " << hex(x.second) << "\n";
  for (auto &c : srv.cases) o << "C " << c.first << " " << hex(c.second.label) << " " << c.second.isSigned << "\n"; for (auto &h : srv.history) o << "H " << hex(h.was) << " " << hex(h.is) << " " << h.at << "\n"; o << "A " << hex(srv.activeCase) << " " << srv.lastSeq << "\n";
  for (auto &r : srv.rec) o << "R " << r.first << " " << r.second.caseId << " " << hex(r.second.body) << " " << r.second.t << " " << r.second.off << " " << r.second.at << " " << r.second.voided << "\n";
}
static void load(const char *f) {
  std::ifstream i(f); std::string l; while (std::getline(i, l)) { std::istringstream s(l); std::string k, a, b, c; s >> k; if (k == "T") s >> T; if (k == "F") { s >> a >> b; flash.files[unhex(a)] = unhex(b); } if (k == "D") { s >> a; flash.dirs.insert(unhex(a)); } if (k == "N") { s >> a >> b; nvs[unhex(a)] = unhex(b); }
    if (k == "C") { bool g; s >> a >> b >> g; srv.cases[a].label = unhex(b); srv.cases[a].isSigned = g; } if (k == "H") { int64_t at; s >> a >> b >> at; srv.history.push_back({unhex(a), unhex(b), at}); } if (k == "A") { s >> a >> srv.lastSeq; srv.activeCase = unhex(a); }
    if (k == "R") { uint32_t q; Stored r; s >> q >> r.caseId >> a >> r.t >> r.off >> r.at >> r.voided; r.body = unhex(a); srv.rec[q] = r; } }
}
static void print(const char *when) {
  printf("   %-34s record:", when); for (auto &r : srv.rec) printf(" %u%s", r.first, r.second.voided ? "(voided)" : ""); printf(" | flash:"); for (auto &f : flash.files) if (f.first.compare(0, 3, "/q/") == 0) { JsonDocument d; deserializeJson(d, f.second); printf(" %ld%s%s", atol(f.first.c_str() + 3), (d["held"] | false) ? "(held)" : "", (d["unk"] | false) ? "(time unknown)" : ""); }
  for (const char *n : {"/undos.json", "/undo.json", "/undo.old"}) if (flash.files.count(n)) { JsonDocument d; deserializeJson(d, flash.files[n]); printf(" | %s:", n); for (JsonVariant v : d.as<JsonArray>()) { if (v.is<JsonObject>()) printf(" %d%s", (int)(v["seq"] | 0), v["no"].isNull() ? "" : "(refused)"); else printf(" %d", (int)v.as<int>()); } }
  printf("\n");
}
static void rowsNow() { printf("   rows on the knob:"); for (auto &d : ns.done) printf(" [%d status %d%s]", d.seq, d.status, d.undone ? " undone" : ""
#ifndef OLDFW
    );
  for (auto &d : ns.done) if (nav::needsLook(d)) printf(" {%d: %s}", d.seq, d.status == 3 ? (std::string("Not sent, ") + d.error.c_str()).c_str() : (std::string("Not undone, ") + d.stands.c_str()).c_str()
#endif
    );
  printf("\n"); }
int main(int argc, char **argv) {
  if (argc < 3) return 2; std::string mode = argv[1]; Serial.capture = &serialText;
#ifndef OLDFW
  if (mode == "make") {
    freshC(); bootOnce(); go(4000);
    auto put = [&](int row) { nav::Input i; i.type = nav::Input::TICK; for (int k = 0; k < 9 && ns.mode.kind != nav::Mode::HOME; k++) { i.type = ns.mode.kind == nav::Mode::LAST ? nav::Input::HOLD : nav::Input::TURN; if (ns.mode.kind == nav::Mode::LIST) { i.type = nav::Input::SWIPE; i.s = "right"; } i.dir = 1; feed(i); iter(50); } i.type = nav::Input::TAP; i.index = 0; feed(i); i.index = row; feed(i); i.type = nav::Input::PRESS; feed(i); iter(50); };
    auto undo = [&]() { nav::Input i; i.type = nav::Input::HOLD; feed(i); iter(50); };
    put(1); go(2000);                                                   // 1 stored, stays
    srv.cases["c2"].isSigned = true; setActive("c2"); go(4000); put(1); go(2000); put(2); go(2000);   // 2 and 3 are for c2, whose record is signed: held
    setActive("c1"); go(4000);
    srv.poison = [](uint32_t q) { return q == 4 ? (int)B_STORE_SILENT : q == 5 ? (int)B_SILENT : 0; };
    put(1); go(1000); undo(); go(25000);                                 // 4 stored, the answer is lost, undone: entry and cancel wait
    auto last = [&]() { return ns.done.empty() ? 0u : (uint32_t)ns.done[0].seq; };
    put(2); while (!srv.firstSent.count(last())) iter(50); { nav::Input i; i.type = nav::Input::TAP; if (ns.mode.kind == nav::Mode::RESULT) undo(); else { net::undoReq(last()); for (auto &d : ns.done) if (d.seq == (int)last()) d.undone = true; } } go(500);   // 5 sent, never stored, undone: both wait
    put(1); while (!srv.rec.count(last())) iter(50); go(300); sock.reachable = false; srv.dropNow = true; go(200); if (ns.mode.kind == nav::Mode::RESULT) undo(); else { net::undoReq(last()); for (auto &d : ns.done) if (d.seq == (int)last()) d.undone = true; } go(500);   // 6 stored, its cancel waits
    sock.reachable = false; srv.dropNow = true; go(500); put(2); go(500);           // 7 waits (no link)
    print("new firmware, no link"); rowsNow(); save(argv[2]); return 0;
  }
#endif
  load(argv[2]); srv.cases["c1"].active.push_back({0, FOREVER}); T += 60000;
#ifdef OLDFW
  if (argc > 5) { srv.newApp = false; if (std::string(argv[5]) == "oldgw") srv.newGw = false; }
#endif
  sock.reachable = argc <= 4 || std::string(argv[4]) != "offline"; bootOnce(); print("at the start"); go((int64_t)atoi(argv[3]) * 60000); print("later"); rowsNow(); save(argv[2]);
}
