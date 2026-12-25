// Directed tests on the real firmware code. Each prints what happens; a line that starts with "BAD" is a finding.
#include "actions.h"
static int bads = 0;
static void out(bool good, const std::string &s) { if (!good) bads++; printf("  %s %s\n", good ? "ok  " : "BAD ", s.c_str()); }
static void head(const char *s) { printf("\n%s\n", s); }
static void start(bool link = true) { freshWorld(); bootRealMenu = false; bootOnce(); drawn = lookAt(); if (link) waitFor(4000); }
static uint32_t press(int item = 0, int off = 0) { size_t n = presses.size(); doStore(item, off); return presses.size() > n ? presses.back().seq : 0; }
static bool stored(uint32_t s) { return srv.rec.count(s); }
static bool standing(uint32_t s) { return srv.rec.count(s) && !srv.rec[s].voided; }
static bool inLast(uint32_t s) { for (auto *d : nav::lastRows(ns)) if (d->seq == (int)s) return true; return false; }
static std::string N(long long v) { return std::to_string(v); }
static std::string value() { std::string v = nav::screen(ns).value.c_str(); for (char &c : v) if (c == '\n') c = '/'; return v; }

int main() {
  head("1. undo.json: power fails between the truncation and the content of the next undo");
  {
    start(); uint32_t a = press(), b = press(); (void)b; waitFor(1200);
    sock.reachable = false; iterate(50);
    toLast(); input(nav::Input::TAP, 1); input(nav::Input::PRESS);   // cancel a, the knob is off line
    out(!inLast(a) && net::undoOps.size() == 1 && flash.files["/undo.json"] == "[" + N(a) + "]", "undo of " + N(a) + " is on flash, the row is gone from Last (the person sees it as undone)");
    flash.cutAfter = 1;
    try { toLast(); input(nav::Input::TAP, 0); input(nav::Input::PRESS); } catch (PowerCut &) { powerCycle(5000); }   // cancel b: cut
    printf("       undo.json after the cut: \"%s\"\n", flash.files["/undo.json"].c_str());
    settle(20);
    out(!standing(a), "after the restart and the link, entry " + N(a) + (standing(a) ? " STANDS in the record; \"Not undone\" shown: " + N(notUndoneShown.count(a)) : " is voided"));
  }
  {
    start(); uint32_t a = press(); waitFor(1200);
    sock.reachable = false; iterate(50); press(); waitFor(300);
    sock.reachable = true; waitFor(40000); uint32_t c = press(); waitFor(1200);
    sock.reachable = false; iterate(50);
    toLast(); input(nav::Input::TAP, 2); input(nav::Input::PRESS);
    toLast(); input(nav::Input::TAP, 0); input(nav::Input::PRESS);
    out(net::undoOps.size() == 2, "two undos wait (" + N(a) + ", " + N(c) + ")");
    sock.reachable = true;
    try { for (int k = 0; k < 4000 && net::undoOps.size() == 2; k++) { iterate(50); if (net::out.kind == 'U') flash.cutAfter = 1; } } catch (PowerCut &) { powerCycle(5000); }
    settle(20);
    out(!standing(a) && !standing(c), "power fails while the answer to the FIRST undo is written: " + N(a) + (standing(a) ? " stands, " : " voided, ") + N(c) + (standing(c) ? " STANDS, nobody told" : " voided"));
  }

  head("2. Entries that never get a final answer: does a new entry still go?");
  for (int kind : {(int)B_SILENT, (int)B_RETRY}) {
    for (int n : {1, 2, 3, 4, 5, 10, 18, 19, 25}) {
      start(); sock.reachable = false; iterate(50);
      uint32_t firstOnes = 0; for (int k = 0; k < n; k++) firstOnes = press();
      srv.poison = [=](uint32_t s) { return s <= firstOnes ? kind : 0; };
      sock.reachable = true; waitFor(4000);
      uint32_t fresh = press(); int64_t t0 = T;
      while (!stored(fresh) && T - t0 < 24LL * 3600000) iterate(100);
      double min = (T - t0) / 60000.0; char b[200];
      uint32_t late = 0; double min2 = 0; if (stored(fresh)) { waitFor(640000); late = press(); t0 = T; while (!stored(late) && T - t0 < 24LL * 3600000) iterate(100); min2 = (T - t0) / 60000.0; }
      snprintf(b, sizeof b, "%2d old entries that get %s: a new entry goes after %.1f min%s", n, kind == B_SILENT ? "no answer (20 s each)" : "only `retry` (3 s each)", min, stored(fresh) ? "" : " NEVER (24 h)");
      std::string s = b; if (late) { snprintf(b, sizeof b, "; one pressed 10 min later after %.1f min%s", min2, stored(late) ? "" : " NEVER (24 h)"); s += b; }
      out(stored(fresh) && (!late || stored(late)), s);
      if (!stored(fresh)) break;
    }
  }

  head("3. millis() wraps after 49.7 days");
  {
    millisAtBoot = 0xFFFFFFFFu - 60000u; start();   // 60 s before the wrap
    srv.b.kind = B_RETRY; srv.b.left = 1; uint32_t a = press(); waitFor(1200);
    printf("       last `retry` at millis %u, holdUntil %u\n", (unsigned)hostMillis, (unsigned)net::holdUntil);
    waitFor(4000); out(stored(a), "before the wrap: sent again after 3 s");
    waitFor(70000);
    printf("       now millis %u, holdUntil %u, clock of the knob is %.2f days off\n", (unsigned)hostMillis, (unsigned)net::holdUntil, (nowMs() - T) / 86400000.0);
    uint32_t b = press(); int64_t t0 = T; while (!stored(b) && T - t0 < 6 * 3600000) iterate(100);
    out(stored(b), "an entry pressed after the wrap " + std::string(stored(b) ? "is sent" : "is NOT sent within 6 h (now < holdUntil stays true until millis() is back there: 49 days)"));
    if (b) { JsonDocument d; Q.get(b, d); printf("       its time on flash is %.2f days off\n", ((double)d["t_ms"].as<long long>() - presses.back().made) / 86400000.0); }
    millisAtBoot = 5;
  }

  head("4. The flash is full or fails");
  {
    start(); flash.full = true; uint32_t a = press();
    out(value().find("Kept") == std::string::npos, "a press that could not be written says: \"" + value() + "\", link is up, sent: " + (stored(a) ? "yes" : "no"));
    waitFor(12000); bool row = inLast(a); flash.full = false; powerCycle(5000); settle(20);
    out(stored(a) || inLast(a), std::string("in Last before the restart: ") + (row ? "yes" : "no") + "; after a restart: " + (inLast(a) ? "there" : "GONE, nobody told"));
  }
  {
    start(); uint32_t a = press(); waitFor(1200); sock.reachable = false; iterate(50); flash.full = true;
    toLast(); input(nav::Input::TAP, 0); input(nav::Input::PRESS); flash.full = false; powerCycle(5000); settle(20);
    out(!standing(a), "an undo that could not be written, then a restart: the entry " + std::string(standing(a) ? "STANDS, nobody told" : "is voided"));
  }
  {
    start(); sock.reachable = false; iterate(50); uint32_t a = press(); flash.failRemove = true; input(nav::Input::HOLD); flash.failRemove = false; sock.reachable = true; settle(20);
    out(!standing(a), "an undo of a waiting entry whose file cannot be removed: the entry " + std::string(standing(a) ? "is sent and STANDS, nobody told" : "does not stand"));
  }

  head("5. A file that cannot be read (an empty one, left by the older software after a power cut)");
  {
    start(); flash.files["/q/0000000007.json"] = ""; powerCycle(5000); settle(20);
    out(inLast(7) || !Q.has(7), std::string("on flash: ") + (Q.has(7) ? "yes" : "no") + ", in Last: " + (inLast(7) ? "yes" : "no (nobody is told that an entry was lost)"));
  }

  head("6. A welcome that is still in the event ring when Wi-Fi drops is used after the next join");
  {
    start(); press(); waitFor(12000);
    double before = (nowMs() - T) / 1000.0;
    srv.dropNow = true; iterate(50); while (!sock.up) iterate(50);   // the socket reconnects; the welcome arrives in the same loop pass in which Wi-Fi goes away
    std::string w = "{\"type\":\"welcome\",\"now\":\"" + std::string(net::isoOf(T).c_str()) + "\"}";
    net::wsEvent(WStype_TEXT, (uint8_t *)w.data(), w.size()); WiFi.radio = false; srv.jobs.clear(); T += 5; hostMillis += 5; net::tick();
    waitFor(30 * 60000); sock.reachable = false; WiFi.radio = true;   // Wi-Fi is back after 30 min, the gateway is not reachable yet
    waitFor(20000);
    double after = (nowMs() - T) / 1000.0;
    uint32_t b = press(); char t[200]; snprintf(t, sizeof t, "clock of the knob: %.1f s off before, %.1f s off after the join; a press now gets a time %.1f min off", before, after, (nowMs() - T) / 60000.0);
    out(fabs(after) < 16, t);
    sock.reachable = true; settle(20);
    if (stored(b)) printf("       the server stored it %.1f min off\n", (srv.rec[b].t - presses.back().made) / 60000.0); else { JsonDocument d; Q.get(b, d); printf("       the server refused it: %s\n", (const char *)(d["why"] | "")); }
  }

  head("7. Late entries of a closed case, one undone after a lost reply: the undo goes after all waiting entries");
  for (int n : {0, 5, 20, 40}) {
    start(); srv.b.kind = B_SILENT; srv.b.left = 1; uint32_t a = press(); waitFor(300); sock.reachable = false; iterate(50); input(nav::Input::HOLD);   // sent, no reply, undone
    for (int k = 0; k < n; k++) press();
    setActive("c2"); waitFor(1200); srv.b = Behaviour(); sock.reachable = true;
    settle(20);
    out(!standing(a), N(n) + " entries wait behind it: the undone entry " + (standing(a) ? "STANDS (undo refused: later than 10 s after the store)" : "is voided"));
  }

  head("8. \"Not undone\": what the person is told");
  {
    start(); uint32_t a = press(), b = press(2); waitFor(12000); setActive("c2");
    sock.reachable = false; waitFor(300);   // the knob still shows c1
    toLast(); input(nav::Input::TAP, 1); input(nav::Input::PRESS); toLast(); input(nav::Input::TAP, 0); input(nav::Input::PRESS); goHome();
    sock.reachable = true; int64_t firstAt = 0, secondAt = 0; std::string one, two;
    for (int k = 0; k < 2000; k++) { iterate(20); if (ns.mode.kind == nav::Mode::RESULT && ns.mode.undoRefusal) { if (ns.mode.entrySeq == (int)a && !firstAt) { firstAt = T; one = value(); } if (ns.mode.entrySeq == (int)b && !secondAt) { secondAt = T; two = value(); } } }
    printf("       two undos of a closed case refused: \"%s\", then %lld ms later \"%s\"\n", one.c_str(), (long long)(secondAt - firstAt), two.c_str());
    out(one.find("Alpha") != std::string::npos, "the screen names the entry: " + std::string(one.find("Alpha") != std::string::npos ? "yes" : "no"));
    waitFor(12000);
    out(inLast(a) && inLast(b), std::string("after 10 s the two entries stand in the record; in Last: ") + (inLast(a) || inLast(b) ? "yes" : "no (their case is not on screen), no trace on the knob but /log.txt"));
  }

  head("9. A refused undo that arrives while a dose is being confirmed");
  {
    int lostPress = 0, tried = 0; std::string scr;
    for (int lat = 300; lat <= 1500; lat += 100) {
      start(); press(); waitFor(12000);
      toLast(); input(nav::Input::TAP, 0); srv.b.kind = B_NORMAL; srv.b.left = 1; srv.b.latency = lat; srv.cases["c1"].isSigned = true; input(nav::Input::PRESS);
      goHome(); input(nav::Input::TAP, 0); input(nav::Input::TAP, 1);
      if (ns.mode.kind != nav::Mode::CONFIRM) continue;      // the person sees Confirm and starts to press
      tried++; size_t n = presses.size(); react(300); bool gone = ns.mode.kind != nav::Mode::CONFIRM; input(nav::Input::PRESS);
      if (presses.size() == n) { lostPress++; scr = std::string("the press landed on ") + (gone ? "\"Not undone\"" : "?") + ", then the screen is " + KIND[ns.mode.kind]; }
    }
    out(!lostPress, "13 arrival times, " + N(tried) + " on an open Confirm: " + N(lostPress) + " presses did not store the dose (" + scr + ")");
  }

  head("10. This firmware with the app from before this change (it asks only: is the case active now?). NOT RUN by the reviewer");
  {
    start(); srv.oldApp = true; sock.reachable = false; iterate(50); setActive("c2"); waitFor(60000);
    uint32_t a = press();                       // off line, the knob still shows c1: this dose belongs to the patient of c2
    sock.reachable = true; waitFor(30000); out(!stored(a), "pressed after c1 closed: refused, held");
    setActive("c1"); srv.jobs.push_back({T + 30, sock.conn, []() { return menuFrame(); }}); waitFor(30000);
    out(!stored(a), "c1 is made active again: the held entry " + std::string(stored(a) ? "is STORED in " + srv.rec[a].caseId + " (rule R1 is broken)" : "stays held"));
  }
  printf("\n%d lines BAD\n", bads);
}
