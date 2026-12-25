// Round 2: single cases, each written out by hand. usage: directed      Every line says what the firmware does; `**` marks what the review calls a finding.
#include "actions.h"
static void head(const char *s) { printf("\n== %s\n", s); }
static void start() { freshWorld(); bootOnce(); drawn = lookAt(); waitFor(4000); }
static std::string rows() { std::string s; for (auto &d : ns.done) s += "[" + std::to_string(d.seq) + " status " + std::to_string(d.status) + (d.undone ? " undone" : "") + (d.hasStands ? std::string(" NOT UNDONE: ") + d.stands.c_str() : "") + (d.told ? " told" : "") + "]"; return s.empty() ? "(none)" : s; }
static std::string onFlash() { std::string s; for (auto &f : flash.files) if (f.first != "/log.txt" && f.first != "/menu.json") s += f.first + " "; return s.empty() ? "(empty)" : s; }
static std::string rec() { std::string s; for (auto &r : srv.rec) s += std::to_string(r.first) + (r.second.voided ? "(voided) " : " "); return s.empty() ? "(empty)" : s; }
static void show(const char *when) { printf("   %s: record %s| flash %s| rows %s\n", when, rec().c_str(), onFlash().c_str(), rows().c_str()); }
int main() {
  head("1. the file of a stored entry cannot be removed (flash error); a second dose is given");
  start(); doStore(0, 0); flash.cannotRemove.insert(Queue::path(1).c_str()); waitFor(2000); long e0 = srv.entries; doStore(1, 0); waitFor(600000);
  printf("   10 minutes later: entry 1 was sent %ld more times, entry 2 %s\n", srv.entries - e0, srv.rec.count(2) ? "is stored" : "** was never sent"); show("now");
  { powerCycle(5000); waitFor(600000); printf("   after a restart and 10 more minutes: entry 2 %s\n", srv.rec.count(2) ? "is stored" : "** still not sent"); }

  head("2. no room on flash at the first welcome, with an entry that was made before it");
  freshWorld(); bootRealMenu = true; sock.reachable = false; bootOnce(); drawn = lookAt(); waitFor(2000); doStore(0, 0); show("off line"); flash.full = true; sock.reachable = true; waitFor(15000); flash.full = false; waitFor(1200000);
  printf("   flash works again for 20 minutes: entry 1 %s\n", srv.rec.count(1) ? "is stored" : "** not sent; it has no time in its file and nothing gives it one until a restart"); show("now");
  powerCycle(5000); waitFor(60000); show("after a restart"); { for (auto &d : ns.done) printf("   reason: %s\n", d.error.c_str()); } bootRealMenu = false;

  head("3. the link comes back with 40 held entries and a new dose is given at that moment");
  start(); srv.cases["c1"].isSigned = true; for (int k = 0; k < 40; k++) { doStore(0, 0); waitFor(300); } waitFor(5000);
  srv.cases["c1"].isSigned = false; srv.poison = [](uint32_t s) { return s <= 40 ? (int)B_SILENT : 0; }; srv.dropNow = true; waitFor(6000); doStore(1, 0); int64_t t0 = T; while (!srv.rec.count(41) && T - t0 < 3600000) iterate(50);
  printf("   the server gives no answer for any of the 40: the new dose is stored %.1f s after its press\n", (T - t0) / 1000.0);

  head("4. every entry that waits gets no answer (12 waiting), the menu request of the knob");
  start(); sock.reachable = false; srv.dropNow = true; waitFor(500); for (int k = 0; k < 12; k++) doStore(0, 0); srv.poison = [](uint32_t s) { return (int)B_SILENT; }; long m0 = srv.menus; sock.reachable = true; waitFor(4000); t0 = T; while (srv.menus == m0 && T - t0 < 7200000) iterate(100);
  printf("   first request for a menu after the link came back: %.0f minutes later (clock, case and `late` come only by pushes until then; synced %d, late %d)\n", (T - t0) / 60000.0, (int)net::synced, (int)net::late);

  head("5. the same with a step of the server's clock by 5 minutes in this time");
  start(); sock.reachable = false; srv.dropNow = true; waitFor(500); for (int k = 0; k < 12; k++) doStore(0, 0); srv.poison = [](uint32_t s) { return s <= 12 ? (int)B_SILENT : 0; }; sock.reachable = true; waitFor(4000); srvOff += 300000; t0 = T; while (llabs(nowMs() - S()) > 1500 && T - t0 < 7200000) iterate(100);
  printf("   the clock of the knob is right again after %.0f minutes\n", (T - t0) / 60000.0);

  head("6. forward again: /undo.json of the older firmware beside /undos.json and an older /undo.old, power cut at every flash change of the start");
  { int cuts = 0, lost = 0, twice = 0; for (long c = 0; c < 40; c++) {
      freshWorld(); Preferences q; q.begin("knobq"); q.putUInt("seq", 12); flash.dirs.insert("/q");
      auto file = [](uint32_t n, bool held) { flash.files[Queue::path(n).c_str()] = "{\"seq\":" + std::to_string(n) + ",\"caseId\":\"c1\",\"line\":\"Alpha given\",\"off\":0,\"up_ms\":1,\"boot\":1,\"clock\":true,\"t_ms\":1798199990000" + std::string(held ? ",\"held\":true,\"why\":\"record_signed\"" : "") + ",\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"alpha\"}}}"; };
      file(4, false); file(7, true); file(11, false);
      flash.files["/undos.json"] = "[{\"seq\":7,\"clock\":\"17:29\",\"line\":\"Alpha given\",\"label\":\"Case c1\",\"caseId\":\"c1\"},{\"seq\":2,\"clock\":\"17:20\",\"line\":\"Gamma given\",\"label\":\"Case c1\",\"caseId\":\"c1\",\"no\":\"case_closed\"}]";
      flash.files["/undo.json"] = "[4,9]"; flash.files["/undo.old"] = "[1]";
      flash.cutAfter = c; bool cut = false; try { bootOnce(); } catch (PowerCut &) { cut = true; }
      if (cut) { cuts++; T += 3000; flash.cutAfter = -1; bootOnce(); }
      std::set<uint32_t> have; for (auto &x : net::cancels) { if (have.count(x.seq)) twice++; have.insert(x.seq); }
      if (have != std::set<uint32_t>{2, 4, 7, 9} || flash.files.count("/undo.json")) lost++;
      std::string w = agree(); if (!w.empty()) { lost++; printf("   ** %s\n", w.c_str()); }
      if (!cut) break; }
    printf("   %d cuts: cancels lost %d, twice %d\n", cuts, lost, twice); }

  head("7. the hold for Undo meets a refusal: the entry is refused while the knob is held down");
  start(); srv.b.left = 3; srv.b.latency = 700; srv.cases["c1"].isSigned = true; doStore(0, 0); react(400); printf("   screen before: %s, ", nav::screen(ns).title.c_str()); react(500); printf("at the end of the hold: %s, ", nav::screen(ns).title.c_str()); input(nav::Input::HOLD); printf("after the hold: %s\n", KIND[ns.mode.kind]); waitFor(3000); show("now");
  srv.cases["c1"].isSigned = false; srv.b = Behaviour(); waitFor(60000); show("the record is opened again");
  return 0;
}
