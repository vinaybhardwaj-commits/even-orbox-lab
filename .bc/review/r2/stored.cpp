// Round 2: Book::stored (cc6f9d5) in every order of events. Entry 1 is stored by the server, its file cannot be deleted. Then every sequence of `depth` events out of eight.
// usage: stored <depth> [unreadable]     unreadable: the same bad place on the flash also cannot be read
#include "actions.h"
static bool unreadable = false;
static const char *EV[] = {"the person cancels it", "restart", "the flash works again", "link off", "link on", "3 s pass", "the next answer is lost", "a second dose"};
static void ev(int k) {
  switch (k) {
    case 0: { int at = -1; if (!toLast()) return; auto rows = nav::lastRows(ns); for (size_t j = 0; j < rows.size(); j++) if (rows[j]->seq == 1) at = (int)j; if (at >= 0) doLastRow(at, 0); break; }
    case 1: powerCycle(2000); break;
    case 2: flash.cannotRemove.clear(); break;
    case 3: sock.reachable = false; srv.dropNow = true; iterate(50); break;
    case 4: sock.reachable = true; iterate(50); break;
    case 5: waitFor(3000); break;
    case 6: srv.b = Behaviour(); srv.b.kind = B_STORE_SILENT; srv.b.left = 1; break;
    case 7: doStore(1, 0); break;
  }
}
int main(int argc, char **argv) {
  int depth = argc > 1 ? atoi(argv[1]) : 4; unreadable = argc > 2;
  std::map<std::string, std::pair<long, std::string>> hits; long runs = 0, total = 1; for (int k = 0; k < depth; k++) total *= 8;
  for (int late = 0; late < 2; late++) for (long c = 0; c < total; c++) {   // late: the events begin before the server's ok reaches the knob
    freshWorld(); bootOnce(); drawn = lookAt(); waitFor(4000);
    flash.cannotRemove.insert(Queue::path(1).c_str());
    if (late) { srv.b.left = 1; srv.b.latency = 1500; } doStore(0, 0); if (!late) waitFor(1500);
    std::string seq; long x = c; std::vector<int> evs; for (int k = 0; k < depth; k++) { evs.push_back((int)(x % 8)); x /= 8; }
    bool spoiled = false;
    for (int k : evs) { if (unreadable && !spoiled && flash.files.count(Queue::path(1).c_str()) && net::cAcked) { flash.files[Queue::path(1).c_str()] = "\x01garbage"; spoiled = true; } ev(k); std::string w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w); }
    if (unreadable && !spoiled && flash.files.count(Queue::path(1).c_str()) && net::cAcked) flash.files[Queue::path(1).c_str()] = "\x01garbage";
    std::string left = settle(25); if (!left.empty()) violation("BLOCKED", left);                // the link and the flash work again
    judgePresses("settled"); for (const char *k : {"STORED AND STILL ON THE KNOB", "CANCELLED, STILL ON THE KNOB"}) if (isStoredOf(net::book, 1, 0)) found.erase(k);   // by design until a restart
    auto falseSaved = [&](const char *when) { const nav::Done *row = nullptr; for (auto &d : ns.done) if (d.seq == 1) row = &d; auto r = srv.rec.find(1); if (row && row->status == 1 && !row->undone && !row->hasStands && r != srv.rec.end() && r->second.voided) violation("SHOWN AS SAVED, BUT IT IS CANCELLED", when); };
    falseSaved("settled"); long e = srv.entries; waitFor(60000); if (srv.entries > e + 1) violation("SENT AGAIN AND AGAIN", std::to_string(srv.entries - e));
    powerCycle(3000); left = settle(25); if (!left.empty()) violation("BLOCKED", left + " (after a restart)"); judgePresses("after a restart"); falseSaved("after a restart"); if (flash.files.count(Queue::path(1).c_str())) violation("THE FILE IS STILL THERE AFTER A RESTART WITH A GOOD FLASH", "");
    runs++;
    if (found.count("CANCELLED, STANDS IN THE RECORD, NOBODY TOLD")) { bool restartFirst = false; for (int k : evs) { if (k == 1) restartFirst = true; if (k == 0) break; } if (!restartFirst) violation("  of these, with no restart before the cancel", ""); }
    for (auto &f : found) { auto &h = hits[f.first]; if (!h.first++) { h.second = late ? "(before the ok) " : "(after the ok) "; for (int k : evs) h.second += std::string(EV[k]) + "; "; h.second += "=> " + f.second; } }
  }
  printf("%ld sequences%s\n", runs, unreadable ? ", file unreadable too" : ""); for (auto &h : hits) printf("  %6ld x %s\n           first: %s\n", h.second.first, h.first.c_str(), h.second.second.c_str()); if (hits.empty()) printf("  nothing wrong\n");
}
