// Runs as lists of actions, so that a run can be made shorter.
#pragma once
#include "person.h"
#include <random>
struct Action { int k, a, b, c; };
enum { A_STORE, A_UNDO, A_ROW, A_WAIT, A_LINK, A_CASE, A_SIGN, A_SERVER, A_CUT, A_RESTART, A_NOISE, A_KINDS };
static const uint32_t WAITS[] = {300, 1200, 4000, 9500, 26000, 70000, 640000};
static const int LAT[] = {20, 400, 3000, 15000, 25000, 45000};
static std::string show(const Action &x) {
  char b[160]; const char *item[] = {"Alpha", "Gamma", "Beta", "Blood loss"}; int off[] = {0, 2, 5, 10};
  switch (x.k) {
    case A_STORE: snprintf(b, sizeof b, "store %s, %d min ago", item[x.a], off[x.b]); break;
    case A_UNDO: snprintf(b, sizeof b, "undo on the Result (%s)", x.a ? "touch" : "hold"); break;
    case A_ROW: { const char *h[] = {"cancel/remove by knob", "cancel/remove by touch", "open and leave it open", "open and go back"}; snprintf(b, sizeof b, "Last, row %d: %s", x.a, h[x.b]); break; }
    case A_WAIT: snprintf(b, sizeof b, "wait %u ms", WAITS[x.a]); break;
    case A_LINK: { const char *h[] = {"socket drops (comes back)", "gateway not reachable", "gateway reachable", "Wi-Fi off", "Wi-Fi on"}; snprintf(b, sizeof b, "%s", h[x.a]); break; }
    case A_CASE: snprintf(b, sizeof b, x.a ? "active case c%d" : "no active case", x.a); break;
    case A_SIGN: snprintf(b, sizeof b, "record c%d %s", x.a, x.b ? "signed" : "opened again"); break;
    case A_SERVER: snprintf(b, sizeof b, "the next %d answers: %s, %d ms%s", x.b, BNAME[x.a], LAT[x.c & 7], x.c & 8 ? ", decided at the end" : ""); break;
    case A_CUT: snprintf(b, sizeof b, "power fails after %d more flash changes", x.a); break;
    case A_RESTART: snprintf(b, sizeof b, "power off and on (%d s)", x.a); break;
    default: snprintf(b, sizeof b, "input %d/%d", x.a, x.b);
  }
  return b;
}
static void waitFor(uint32_t ms) { uint32_t t = 0; while (t < ms) { uint32_t d = t < 3000 ? 50 : t < 40000 ? 100 : 500; if (d > ms - t) d = ms - t; iterate(d); t += d; } }
/** Power fails and comes back after `off` ms; a cut inside the start itself starts again. */
static void powerCycle(int64_t off) {
  hasOpenPress = false;
  if (openUndo) { Press *p = pressOf(openUndo); if (p) p->undoOpen = true; openUndo = 0; }
  decided = 0;
  T += off; for (int k = 0; k < 20; k++) try { if (flash.cutAfter == 0) flash.cutAfter = -1; bootOnce(); drawn = lookAt(); return; } catch (PowerCut &) { T += 3000; }
}
static void act(const Action &x) {
  if (traceTo) traceTo->push_back("* " + show(x));
  switch (x.k) {
    case A_STORE: doStore(x.a, x.b); break;
    case A_UNDO: doUndoResult(x.a); break;
    case A_ROW: doLastRow(x.a, x.b); break;
    case A_WAIT: waitFor(WAITS[x.a]); break;
    case A_LINK: if (x.a == 0) srv.dropNow = true; else if (x.a <= 2) sock.reachable = x.a == 2; else WiFi.radio = x.a == 4; if (x.a == 4) WiFi.joined = false; iterate(50); break;
    case A_CASE: setActive(x.a ? "c" + std::to_string(x.a) : std::string()); if (sock.up) srv.jobs.push_back({T + 30, sock.conn, []() { return menuFrame(); }}); break;
    case A_SIGN: { std::string id = "c" + std::to_string(x.a); srv.cases[id].isSigned = x.b; if (sock.up && srv.activeCase == id) srv.jobs.push_back({T + 30, sock.conn, []() { return menuFrame(); }}); break; }
    case A_SERVER: srv.b = Behaviour(); srv.b.kind = x.a; srv.b.left = x.b; srv.b.latency = LAT[x.c & 7]; srv.b.decideLate = x.c & 8; break;
    case A_CUT: flash.cutAfter = x.a; break;
    case A_RESTART: powerCycle((int64_t)x.a * 1000); break;
    case A_NOISE: {
      const char *dirs[] = {"left", "right", "up", "down"}, *ids[] = {"save", "back", "cancel", "undo", "keep", "step:50"};
      switch (x.a) { case 0: input(nav::Input::TURN, x.b & 1 ? 1 : -1); break; case 1: input(nav::Input::PRESS); break; case 2: input(nav::Input::HOLD); break; case 3: input(nav::Input::TAP, x.b % 8); break; case 4: input(nav::Input::SWIPE, 0, dirs[x.b % 4]); break; case 5: input(nav::Input::BUTTON, 0, ids[x.b % 6]); break; default: input(nav::Input::TOUCH_HOLD); }
      break;
    }
  }
}
static bool quiet() {
  if (!net::welcomed || net::out.kind == 'E' || net::out.kind == 'U' || !net::undoOps.empty()) return false;
  std::vector<uint32_t> v; Q.seqs(v);
  for (uint32_t s : v) { if (net::book.isNever(s)) continue; hold::Book::Held *h = net::book.findHeld(s); if (!h || h->due) return false; }
  for (auto &j : srv.jobs) if (j.conn == sock.conn) return false;
  return true;
}
static std::string settle(int minutes) {
  srv.b = Behaviour(); srv.dropNow = false; sock.reachable = true; if (!WiFi.radio) { WiFi.radio = true; WiFi.joined = false; } flash.cutAfter = -1;
  int64_t t0 = T, calm = 0;
  while (T - t0 < (int64_t)minutes * 60000) { uint32_t d = T - t0 < 60000 ? 50 : 100; iterate(d); if (quiet()) { calm += d; if (calm > 14000) return ""; } else calm = 0; }
  std::string s; std::vector<uint32_t> v; Q.seqs(v); for (uint32_t x : v) if (!net::book.isHeld(x)) s += " entry " + std::to_string(x); for (uint32_t u : net::undoOps) s += " undo " + std::to_string(u);
  return s.empty() ? " (link)" : s;
}
static void freshWorld() {
  flash = ReviewFlash(); nvs.clear(); srv = Server(); sock = Socket(); WiFi = RWiFi(); presses.clear(); found.clear(); notUndoneShown.clear(); drawn = Drawn(); decided = 0; hasOpenPress = false; openUndo = 0; openedOther = 0; refusedDemo = 0;
  T = 1798200000000LL;
  srv.cases["c1"].label = "Case c1"; srv.cases["c2"].label = "Case c2"; srv.cases["c3"].label = "Case c3";
  setActive("c1");
  Preferences c; c.begin("cfg"); c.putString("name", "k"); c.putString("token", "t"); c.putString("wifi_ssid_1", "theatre"); c.putString("wifi_psk_1", "12345678"); c.putString("gw_url_1", "wss://gw/ws"); c.putString("gw_net_1", "theatre"); c.putInt("net", 2);
  Serial.capture = &serialText;
}
static void runActions(const std::vector<Action> &list) {
  freshWorld(); flash.trace = traceTo;
  try { bootOnce(); } catch (PowerCut &) { powerCycle(1000); }
  drawn = lookAt(); waitFor(4000);   // Wi-Fi, socket, welcome, menu
  for (const Action &x : list) {
    try { act(x); } catch (PowerCut &) { say("power is off"); powerCycle(5000); }
    std::string w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w);
    for (auto &d : ns.done) if (d.status == 1 && !srv.rec.count((uint32_t)d.seq)) violation("SHOWN AS SAVED, NOT STORED", std::to_string(d.seq));
  }
  if (traceTo) traceTo->push_back("* everything works again, settle");
  std::string left;
  for (int k = 0; k < 3; k++) try { left = settle(25); break; } catch (PowerCut &) { powerCycle(1000); }
  if (!left.empty()) violation("BLOCKED", left);
  std::string w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w);
  judgePresses("settled");
  if (srv.reuse) violation("A NUMBER SENT AGAIN WITH ANOTHER CONTENT", std::to_string(srv.reuse));
  // one more power cycle: the same picture comes back
  if (traceTo) traceTo->push_back("* power off and on, settle");
  powerCycle(60000); w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w + " (after a restart)");
  left = settle(25); if (!left.empty()) violation("BLOCKED", left);
  w = agree(); if (!w.empty()) violation("LIST, FLASH AND BOOK DO NOT AGREE", w + " (after a restart)");
  judgePresses("after a restart");
}
static std::vector<Action> shorten(std::vector<Action> list, const std::string &type) {
  auto bad = [&](const std::vector<Action> &l) { runActions(l); return found.count(type) != 0; };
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
