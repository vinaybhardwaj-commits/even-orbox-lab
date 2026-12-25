// Round 2. Runs as lists of actions, so that a run can be made shorter.
#pragma once
#include "person.h"
#include <random>
struct Action { int k, a, b, c; };
enum { A_STORE, A_UNDO, A_ROW, A_WAIT, A_LINK, A_CASE, A_SIGN, A_SERVER, A_CUT, A_RESTART, A_NOISE, A_CLOCK, A_VERSION, A_POISON, A_FLASH, A_KINDS };
static const uint32_t WAITS[] = {300, 1200, 4000, 9500, 26000, 70000, 640000};
static const int LAT[] = {20, 400, 3000, 9000, 21000, 45000};
static const int NET[] = {10, 700, 4000, 12000};
static const int STEPS[] = {-3600000, -300000, -20000, -2500, 2500, 20000, 300000, 3600000};
static std::string show(const Action &x) {
  char b[200]; const char *item[] = {"Alpha", "Gamma", "Beta", "Blood loss"}; int off[] = {0, 2, 5, 10};
  switch (x.k) {
    case A_STORE: snprintf(b, sizeof b, "store %s, %d min ago", item[x.a], off[x.b]); break;
    case A_UNDO: snprintf(b, sizeof b, "undo on the Result (%s)", x.a ? "touch" : "hold"); break;
    case A_ROW: { const char *h[] = {"cancel/remove by knob", "cancel/remove by touch", "open and leave it open", "open and go back"}; snprintf(b, sizeof b, "Last, row %d: %s", x.a, h[x.b]); break; }
    case A_WAIT: snprintf(b, sizeof b, "wait %u ms", WAITS[x.a]); break;
    case A_LINK: { const char *h[] = {"socket drops (comes back)", "gateway not reachable", "gateway reachable", "Wi-Fi off", "Wi-Fi on"}; snprintf(b, sizeof b, "%s", h[x.a]); break; }
    case A_CASE: snprintf(b, sizeof b, x.a ? "active case c%d" : "no active case", x.a); break;
    case A_SIGN: snprintf(b, sizeof b, "record c%d %s", x.a, x.b ? "signed" : "opened again"); break;
    case A_SERVER: snprintf(b, sizeof b, "the next %d messages: %s, work %d ms, network %d ms", x.b, BNAME[x.a], LAT[x.c & 7], NET[x.c >> 3]); break;
    case A_CUT: snprintf(b, sizeof b, "power fails after %d more flash changes", x.a); break;
    case A_RESTART: snprintf(b, sizeof b, "power off and on (%d s)", x.a); break;
    case A_CLOCK: snprintf(b, sizeof b, "the server's clock steps by %.1f s", STEPS[x.a] / 1000.0); break;
    case A_VERSION: snprintf(b, sizeof b, "server: %s gateway, %s app", x.a & 1 ? "new" : "old", x.a & 2 ? "new" : "old"); break;
    case A_POISON: snprintf(b, sizeof b, "from now on the server answers entry %d and its cancel always with: %s", x.a, BNAME[x.b]); break;
    case A_FLASH: { const char *h[] = {"flash: no room", "flash: rename fails", "flash: the file of the oldest entry cannot be removed", "flash: the number counter cannot be written", "flash works again", "flash works again"}; snprintf(b, sizeof b, "%s", h[x.a]); break; }
    default: snprintf(b, sizeof b, "input %d/%d", x.a, x.b);
  }
  return b;
}
static std::map<uint32_t, int> poisoned; static bool flashFailed = false;
static void waitFor(uint32_t ms) { uint32_t t = 0; while (t < ms) { uint32_t d = t < 3000 ? 50 : t < 40000 ? 100 : 500; if (d > ms - t) d = ms - t; iterate(d); t += d; } }
static void (*atPowerLoss)() = nullptr;   // for classify.cpp: the RAM is still as it was
/** Power fails and comes back after `off` ms; a cut inside the start itself starts again. */
static void powerCycle(int64_t off) {
  if (atPowerLoss) atPowerLoss();
  hasOpenPress = false;
  if (openUndo) { Press *p = pressOf(openUndo); if (p) p->undoOpen = true; openUndo = 0; }
  decided = 0; lastSynced = false;
  T += off; for (int k = 0; k < 20; k++) try { if (flash.cutAfter == 0) flash.cutAfter = -1; bootOnce(); drawn = lookAt(); return; } catch (PowerCut &) { T += 3000; }
}
static void setVersion(bool gw, bool app) { if (gw != srv.newGw) srv.dropNow = true; srv.newGw = gw; srv.newApp = app; }
static void act(const Action &x) {
  if (traceTo) traceTo->push_back("* " + show(x));
  switch (x.k) {
    case A_STORE: doStore(x.a, x.b); break;
    case A_UNDO: doUndoResult(x.a); break;
    case A_ROW: doLastRow(x.a, x.b); break;
    case A_WAIT: waitFor(WAITS[x.a]); break;
    case A_LINK: if (x.a == 0) srv.dropNow = true; else if (x.a <= 2) sock.reachable = x.a == 2; else WiFi.radio = x.a == 4; if (x.a == 4) WiFi.joined = false; iterate(50); break;
    case A_CASE: setActive(x.a ? "c" + std::to_string(x.a) : std::string()); break;
    case A_SIGN: srv.cases["c" + std::to_string(x.a)].isSigned = x.b; break;
    case A_SERVER: if (NET[x.c >> 3] > 3000) slowNet = true; srv.b = Behaviour(); srv.b.kind = x.a; srv.b.left = x.b; srv.b.latency = LAT[x.c & 7]; srv.b.net = NET[x.c >> 3]; break;
    case A_CUT: flash.cutAfter = x.a; break;
    case A_RESTART: powerCycle((int64_t)x.a * 1000); break;
    case A_CLOCK: srvOff += STEPS[x.a]; clockStepped = true; lastSynced = false; break;
    case A_VERSION: setVersion(x.a & 1, x.a & 2); iterate(50); break;
    case A_POISON: poisoned[(uint32_t)x.a] = x.b; srv.poison = [](uint32_t q) { auto i = poisoned.find(q); return i == poisoned.end() ? 0 : i->second; }; break;
    case A_FLASH: flash.full = x.a == 0; flash.failRename = x.a == 1; nvsFails = x.a == 3; if (x.a == 2) { std::vector<uint32_t> v; Q.seqs(v); if (!v.empty()) flash.cannotRemove.insert(Queue::path(v[0]).c_str()); } else flash.cannotRemove.clear(); if (x.a < 4) flashFailed = true; break;
    case A_NOISE: {
      const char *dirs[] = {"left", "right", "up", "down"}, *ids[] = {"save", "back", "cancel", "undo", "keep", "step:50"};
      switch (x.a) { case 0: input(nav::Input::TURN, x.b & 1 ? 1 : -1); break; case 1: input(nav::Input::PRESS); break; case 2: input(nav::Input::HOLD); break; case 3: input(nav::Input::TAP, x.b % 8); break; case 4: input(nav::Input::SWIPE, 0, dirs[x.b % 4]); break; case 5: input(nav::Input::BUTTON, 0, ids[x.b % 6]); break; default: input(nav::Input::TOUCH_HOLD); }
      break;
    }
  }
}
static bool quiet() {
  if (!net::welcomed || net::out.kind == 'E' || net::out.kind == 'U' || net::cancelsDirty) return false;
  std::vector<uint32_t> v; Q.seqs(v);
  for (uint32_t s : v) { if (net::book.isNever(s)) continue; hold::Book::Held *h = net::book.findHeld(s); if (!h || (h->due && net::late)) return false; }
  for (auto &c : net::cancels) if (!c.refused && !(inQueue(c.seq) && net::book.isHeld(c.seq) && !net::late)) return false;   // a cancel whose held entry waits for a newer server may wait
  for (auto &c : srv.conns) for (auto &m : c.second.in) if (kindOf(m.json) != "menu") return false;
  for (auto &r : srv.wire) if (r.json.find("\"ack\"") != std::string::npos || r.json.find("\"undone\"") != std::string::npos) return false;
  return true;
}
static std::string settle(int minutes) {
  srv.b = Behaviour(); srv.poison = nullptr; flash.full = flash.failRename = nvsFails = false; flash.cannotRemove.clear(); srv.dropNow = false; sock.reachable = true; if (!WiFi.radio) { WiFi.radio = true; WiFi.joined = false; } flash.cutAfter = -1;
  int64_t t0 = T, calm = 0;
  while (T - t0 < (int64_t)minutes * 60000) { uint32_t d = T - t0 < 60000 ? 50 : 100; iterate(d); if (quiet()) { calm += d; if (calm > 34000) return ""; } else calm = 0; }
  std::string s; std::vector<uint32_t> v; Q.seqs(v); for (uint32_t x : v) if (!net::book.isHeld(x)) s += " entry " + std::to_string(x); for (auto &c : net::cancels) if (!c.refused) s += " cancel " + std::to_string(c.seq);
  return s.empty() ? " (link)" : s;
}
static void freshWorld() {
  flash = ReviewFlash(); nvs.clear(); nvsFails = false; srv = Server(); sock = Socket(); WiFi = RWiFi(); presses.clear(); found.clear(); namedMs.clear(); countedMs.clear(); namedCancelMs.clear(); opened.clear(); noticeOf_.clear();
  drawn = Drawn(); decided = 0; hasOpenPress = false; openUndo = 0; openedOther = 0; refusedDemo = 0; srvOff = readOff = 0; clockStepped = slowNet = false; lastSynced = false;
  poisoned.clear(); flashFailed = false;
  T = 1798200000000LL;
  srv.cases["c1"].label = "Case c1"; srv.cases["c2"].label = "Case c2"; srv.cases["c3"].label = "Case c3";
  T -= 60000; setActive("c1"); T += 60000;
  Preferences c; c.begin("cfg"); c.putString("name", "k"); c.putString("token", "t"); c.putString("wifi_ssid_1", "theatre"); c.putString("wifi_psk_1", "12345678"); c.putString("gw_url_1", "wss://gw/ws"); c.putString("gw_net_1", "theatre"); c.putInt("net", 2);
  Serial.capture = &serialText;
}
static bool idleServer() { for (auto &c : srv.conns) if (c.second.busy || !c.second.in.empty()) return false; return srv.wire.empty(); }
static void clockRight(const char *when) { if (srv.newGw && net::synced && llabs(nowMs() - S()) > 1200) { for (int k = 0; k < 9000 && !idleServer(); k++) iterate(100); for (int k = 0; k < 700; k++) iterate(100); } if (srv.newGw) if (net::synced && llabs(nowMs() - S()) > 1200) violation("CLOCK NOT RIGHT AFTER 100 s OF GOOD LINK", std::to_string((long long)(nowMs() - S())) + " ms " + when); }
static long changesInActions = 0;
/** `cutAt`: the power fails at this flash change of the actions (-1: only where the actions say so). */
static void runActions(const std::vector<Action> &list, long cutAt = -1) {
  freshWorld(); flash.trace = traceTo;
  try { bootOnce(); } catch (PowerCut &) { powerCycle(1000); }
  drawn = lookAt(); waitFor(4000);   // Wi-Fi, socket, welcome, menu
  long c0 = flash.changes; if (cutAt >= 0) flash.cutAfter = cutAt;
  for (const Action &x : list) {
    try { act(x); } catch (PowerCut &) { say("power is off"); powerCycle(5000); }
    std::string w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w);
    for (auto &d : ns.done) if (d.status == 1 && !d.undone && !srv.rec.count((uint32_t)d.seq)) violation(d.hasStands ? "(weak) SAYS \"NOT UNDONE\", BUT THE SERVER NEVER HAD THE ENTRY" : "SHOWN AS SAVED, NOT STORED", std::to_string(d.seq) + " \"" + d.line.c_str() + "\", " + d.stands.c_str());
  }
  changesInActions = flash.changes - c0;
  auto check = [&](const char *what, const char *when) {
    if (traceTo) traceTo->push_back(std::string("* ") + what);
    std::string left; for (int k = 0; k < 3; k++) try { left = settle(25); break; } catch (PowerCut &) { powerCycle(1000); }
    if (!left.empty()) violation("BLOCKED", left + " (" + when + ")");
    std::string w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w + " (" + when + ")");
    judgePresses(when); clockRight(when);
    if (srv.reuse) violation("A NUMBER SENT AGAIN WITH ANOTHER CONTENT", std::to_string(srv.reuse));
  };
  check("everything works again, settle", "settled");
  if (!srv.newGw || !srv.newApp) { setVersion(true, true); srv.dropNow = true; iterate(50); check("the server is the new version again, settle", "after the upgrade"); }
  powerCycle(60000); { std::string w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w + " (after a restart)"); }
  check("power off and on, settle", "after a restart");
}
static std::vector<Action> shorten(std::vector<Action> list, const std::string &type, long cutAt = -1) {
  auto bad = [&](const std::vector<Action> &l) { if (cutAt < 0) { runActions(l); return found.count(type) != 0; } runActions(l); long n = changesInActions; for (long c = 0; c < n; c++) { runActions(l, c); if (found.count(type)) return true; } return false; };
  for (size_t chunk = std::max<size_t>(1, list.size() / 2); chunk >= 1; chunk /= 2) {
    bool again = true;
    while (again) { again = false; for (size_t i = 0; i + chunk <= list.size();) { std::vector<Action> l(list); l.erase(l.begin() + i, l.begin() + i + chunk); if (bad(l)) { list = l; again = true; } else i++; } }
    if (chunk == 1) break;
  }
  for (auto &x : list) {   // simpler values
    Action s = x;
    if (x.k == A_WAIT) for (int v = 0; v < s.a; v++) { x.a = v; if (bad(list)) break; x.a = s.a; }
    if (x.k == A_STORE) { x.a = 0; if (!bad(list)) x.a = s.a; x.b = 0; if (!bad(list)) x.b = s.b; }
    if (x.k == A_SERVER) { for (int v = 1; v < s.b; v++) { x.b = v; if (bad(list)) break; x.b = s.b; } for (int v = 0; v < s.c; v++) { x.c = v; if ((v & 7) < 6 && bad(list)) break; x.c = s.c; } }
  }
  return list;
}
static std::vector<Action> randomRun(uint32_t seed, bool cuts, bool versions, bool clocks, bool poison = false, bool flashBad = false, bool longer = false, bool realOnly = false) {
  std::mt19937 r(seed); auto n = [&](int k) { return (int)(r() % (uint32_t)k); };
  std::vector<Action> l; int len = longer ? 60 + n(140) : 4 + n(28);
  for (int i = 0; i < len; i++) {
    if (poison && n(14) == 0) l.push_back({A_POISON, 1 + n(longer ? 40 : 8), 1 + n(B_KINDS - 1), 0});
    if (flashBad && n(10) == 0) l.push_back({A_FLASH, n(6), 0, 0});
    int x = n(108);
    if (x < 26) l.push_back({A_STORE, n(4), n(3) ? 0 : n(4), 0});
    else if (x < 38) l.push_back({A_UNDO, n(2), 0, 0});
    else if (x < 52) l.push_back({A_ROW, n(8), n(4), 0});
    else if (x < 63) l.push_back({A_WAIT, n(20) ? n(6) : 6, 0, 0});
    else if (x < 71) l.push_back({A_LINK, n(5), 0, 0});
    else if (x < 78) l.push_back({A_CASE, n(4), 0, 0});
    else if (x < 83) l.push_back({A_SIGN, 1 + n(3), n(2), 0});
    else if (x < 92) l.push_back({A_SERVER, n(B_KINDS), 1 + (n(4) ? n(4) : n(14)), (n(3) ? n(2) : n(6)) + 8 * (n(3) ? 0 : n(4))});
    else if (x < 95) { if (cuts) l.push_back({A_CUT, n(9), 0, 0}); }
    else if (x < 97) l.push_back({A_RESTART, n(3) ? 5 : 900, 0, 0});
    else if (x < 102) l.push_back({A_NOISE, n(7), n(24), 0});
    else if (x < 105) { if (clocks) l.push_back({A_CLOCK, n(8), 0, 0}); }
    else if (versions) l.push_back({A_VERSION, n(3) ? n(4) : 3, 0, 0});
  }
  if (realOnly) for (auto &x : l) if ((x.k == A_SERVER && x.a == B_REFUSE) || (x.k == A_POISON && x.b == B_REFUSE)) (x.k == A_SERVER ? x.a : x.b) = B_RETRY;   // only the refusals that the rules of the app give
  return l;
}
