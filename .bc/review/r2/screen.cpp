// Round 2, task 2: the new screen rules with real timing. The main loop runs every 5 to 9 ms, detents come 60 to 150 ms apart in one turn of the hand, a press lasts
// 100 to 200 ms, the eye needs 250 ms. A person works by the knob only. usage: screen <runs> [blind] [seed]      env TRACE=<run> prints one run
#include "person.h"
#include <random>
static std::mt19937 rng;
static int rnd(int a, int b) { return a + (int)(rng() % (uint32_t)(b - a + 1)); }
struct Seen { int kind; int64_t since; } now_;      // the mode on the glass and since when
static int64_t noticeFrom = 0; static bool inNotice = false; static std::vector<uint32_t> noticeNames;
static std::vector<int64_t> noticeEndedByHand, noticeEndedByTime;
static long eatenTurns = 0, eatenPress = 0;
static void loopOnce() {
  iterate((uint32_t)rnd(5, 9));
  bool n = drawn.body;
  if (n && !inNotice) { inNotice = true; noticeFrom = T; noticeNames = drawn.names; }
  if (!n && inNotice) { inNotice = false; noticeEndedByTime.push_back(T - noticeFrom); }
  if (drawn.kind != now_.kind) now_ = {drawn.kind, T};
}
static long swallowed = 0;
static void hand(nav::Input::Type t, int a = 0) {     // one event reaches the loop
  bool n = ns.mode.kind == nav::Mode::NOTICE && ns.mode.hasBody, msg = n || (ns.mode.kind == nav::Mode::RESULT && ns.mode.result == 2);
  nav::Input in; in.type = t; if (t == nav::Input::TURN) in.dir = a; hasOpenPress = false; openUndo = 0; feed(in); if (hasOpenPress) { presses[openPressAt].confirmed = true; } if (openUndo) { Press *p = pressOf(openUndo); if (p) p->undone = true; } hasOpenPress = false; openUndo = 0;
  bool still = (ns.mode.kind == nav::Mode::NOTICE && ns.mode.hasBody) || (ns.mode.kind == nav::Mode::RESULT && ns.mode.result == 2);
  if (msg && still) swallowed++;                       // version 5: the message was too young, the input does nothing
  if (n && !still) { (t == nav::Input::TURN ? eatenTurns : eatenPress)++; noticeEndedByHand.push_back(T - noticeFrom); inNotice = false; say("the notice is ended by the hand after " + std::to_string((long long)(T - noticeFrom)) + " ms"); }
  loopOnce();
}
static void idle(int ms) { int64_t e = T + ms; while (T < e) loopOnce(); }
static void turn(int detents) { int d = detents < 0 ? -1 : 1; for (int k = 0; k < abs(detents); k++) { if (k) idle(rnd(60, 150)); hand(nav::Input::TURN, d); } }
static void press() { idle(rnd(100, 200)); hand(nav::Input::PRESS); }
static bool blind = false;
/** A person who looks sees a notice that has stood for the time the eye needs, reads it, and leaves it. True when there was one. */
static bool readsNotice() { if (blind || !inNotice || T - noticeFrom < 250) return false; int64_t names = T - noticeFrom; (void)names; idle(rnd(1500, 4000)); if (inNotice) press(); idle(rnd(300, 700)); return true; }
/** The mode is what the person expects. A blind person does not look. */
static bool ok(int kind) { return blind || now_.kind == kind || (readsNotice() && now_.kind == kind); }
static long wantStored = 0, gotStored = 0, wrongStored = 0, notStored = 0, replans = 0;
/** One dose: from a Result or Home. item 1 Alpha, 2 Gamma (a list row), 4 blood loss. Returns true when the wanted entry was stored. */
static bool dose(int item, bool leaveByTurn) {
  for (int attempt = 0; attempt < (blind ? 1 : 5); attempt++) {
    if (attempt) replans++;
    size_t before = presses.size(); wantStored += attempt == 0;
    if (!blind) readsNotice();
    if (now_.kind == nav::Mode::RESULT) { if (leaveByTurn) { int back = rnd(1, 3); turn(back); } else press(); idle(rnd(250, 800)); }
    else if (!blind && now_.kind != nav::Mode::HOME) { for (int k = 0; k < 6 && ns.mode.kind != nav::Mode::HOME; k++) { if (ns.mode.kind == nav::Mode::LIST) { turn(-ns.mode.i); idle(200); press(); } else if (ns.mode.kind == nav::Mode::CONFIRM) { nav::Input s; s.type = nav::Input::SWIPE; s.s = "right"; feed(s); loopOnce(); } else press(); idle(rnd(250, 500)); } }
    if (!ok(nav::Mode::HOME)) continue;
    int want = item == 4 ? 1 : 0, at = ns.mode.kind == nav::Mode::HOME ? ns.mode.i : 0, d = want - at; if (d) { turn(d); idle(rnd(250, 600)); }
    if (!ok(nav::Mode::HOME) || (!blind && ns.mode.i != want)) continue;
    press(); idle(rnd(250, 700));
    if (item != 4) { if (!ok(nav::Mode::LIST)) continue; if (item > 1) { turn(item - 1); idle(rnd(250, 600)); } press(); idle(rnd(250, 700)); }
    if (!ok(nav::Mode::CONFIRM)) continue;
    press(); idle(30);
    std::string line = item == 1 ? "Alpha given" : item == 2 ? "Gamma given" : "Blood loss 50 mL";
    if (presses.size() > before) { if (presses.back().line == line) { gotStored++; return true; } wrongStored++; say("A WRONG ENTRY WAS STORED: wanted " + line + ", stored " + presses.back().line); if (blind) return false; }
  }
  notStored++; return false;
}
#include "actions-lite.h"
static bool noRefusal = getenv("NOREFUSAL") != nullptr;   // the same runs, and the record stays open: what goes wrong without any refusal
static void sign(bool on) { srv.cases["c1"].isSigned = on && !noRefusal; }
int main(int argc, char **argv) {
  long runs = argc > 1 ? atol(argv[1]) : 1000; blind = argc > 2 && std::string(argv[2]) == "blind"; uint32_t seed0 = argc > 3 ? (uint32_t)atol(argv[3]) : 1;
  long refusedAll = 0, short250 = 0, short500 = 0, short1000 = 0, never = 0, onResult = 0; std::vector<std::string> t; long tr = getenv("TRACE") ? atol(getenv("TRACE")) : -1;
  for (int scenario = 1; scenario <= 3; scenario++) {
    refusedAll = short250 = short500 = short1000 = never = onResult = 0; wantStored = gotStored = wrongStored = notStored = replans = 0; eatenTurns = eatenPress = swallowed = 0; noticeEndedByHand.clear(); noticeEndedByTime.clear();
    for (long r = 0; r < runs; r++) {
      rng.seed(seed0 * 1000003u + (uint32_t)r * 7 + scenario); freshWorldLite(); if (r == tr) { t.clear(); traceTo = &t; } else traceTo = nullptr;
      inNotice = false; now_ = {0, T}; bootOnce(); drawn = lookAt(); idle(3000);
      srv.b.left = 1000000; srv.b.latency = 0;
      auto lat = [&]() { srv.b.latency = rnd(80, 1500); srv.b.net = rnd(10, 150); };
      int n = rnd(3, 5);
      if (scenario == 1) {          // linked; the record is signed while a person enters doses one after the other
        for (int k = 0; k < n; k++) { if (k == 1) sign(true); lat(); dose(rnd(0, 3) ? rnd(1, 2) : 4, rnd(0, 1)); idle(rnd(300, 2500)); }
      } else if (scenario == 2) {   // no link; the record is signed; the link comes back while the person enters more doses
        sock.reachable = false; srv.dropNow = true; idle(300);
        for (int k = 0; k < 2; k++) { dose(rnd(1, 2), rnd(0, 1)); idle(rnd(300, 2500)); }
        sign(true); lat(); sock.reachable = true;
        for (int k = 0; k < n; k++) { lat(); dose(rnd(0, 3) ? rnd(1, 2) : 4, rnd(0, 1)); idle(rnd(300, 2500)); }
      } else {                      // linked; cancels of saved entries are refused (the record was signed) while the person goes on
        for (int k = 0; k < n; k++) { lat(); dose(rnd(1, 2), rnd(0, 1)); idle(rnd(1700, 2500)); sign(true); if (ns.mode.kind == nav::Mode::RESULT && ns.mode.result != 2) { idle(1000); hand(nav::Input::HOLD); idle(rnd(250, 700)); } sign(k + 1 >= n); if (k + 1 < n) idle(rnd(0, 900)); }
      }
      idle(30000);
      for (auto &d : ns.done) if (nav::needsLook(d) || d.hasStands) {
        refusedAll++; int64_t ms = (namedMs.count(d.seq) ? namedMs[d.seq] : 0) + (countedMs.count(d.seq) ? countedMs[d.seq] : 0) ;
        if (!d.told) never++; if (ms < 250) short250++; if (ms < 500) short500++; if (ms < 1000) short1000++;
        if (d.told && ms < 500) say("entry " + std::to_string(d.seq) + " counts as told, it was on the glass for " + std::to_string((long long)ms) + " ms");
      }
      if (r == tr) { printf("---- scenario %d, run %ld\n", scenario, r); for (auto &x : t) puts(x.c_str()); traceTo = nullptr; }
    }
    std::sort(noticeEndedByHand.begin(), noticeEndedByHand.end()); auto pct = [&](double p) { return noticeEndedByHand.empty() ? 0LL : (long long)noticeEndedByHand[(size_t)(p * (noticeEndedByHand.size() - 1))]; };
    const char *name[] = {"", "linked, the record is signed while doses go in", "the link comes back while doses go in", "linked, cancels are refused"};
    printf("%d. %s (%s person, %ld runs)\n", scenario, name[scenario], blind ? "blind" : "looking", runs);
    printf("   rows that need a look at the end: %ld; counted as told but on the glass for less than 250 ms: %ld, 500 ms: %ld, 1 s: %ld; not told yet: %ld\n", refusedAll, short250, short500, short1000, never);
    printf("   notices of Home ended by the hand: %zu (median %lld ms, a tenth under %lld ms), by their time: %zu; events eaten: %ld detents, %ld presses; inputs swallowed by a young message: %ld\n", noticeEndedByHand.size(), pct(.5), pct(.1), noticeEndedByTime.size(), eatenTurns, eatenPress, swallowed);
    printf("   doses wanted %ld, stored as wanted %ld, another entry stored %ld, not stored %ld, started again %ld\n", wantStored, gotStored, wrongStored, notStored, replans);
  }
}
