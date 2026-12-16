// Contract test: cursors from the real preview menu (menu_preview.json, GET knob-menu, case label replaced) against the APP rules of
// src/app/api/anaes-record/knob-cursor/route.ts (ae5b374): screen, seq, caseId, section, path, item, value, unit, offsetMin. Run from tools/host (run.sh).
#include <Arduino.h>
#include <ArduinoJson.h>
#include <map>
#include <set>
#include <fstream>
#include <sstream>
#include "../../knob/nav.h"
#include "../../knob/cursor.h"
static int fails = 0, passes = 0;
#define CHECK(c, m) do { if (c) { passes++; printf("  PASS contract: %s\n", m); } else { fails++; printf("  FAIL contract: %s\n", m); } } while (0)
using namespace cursor;
struct Held { const Node *node; std::string section; };
static std::map<std::string, Held> idx; static std::set<std::string> sectionIds;
static void indexNode(const Node &n, const std::string &sec) { if (n.id.length()) idx[n.id.c_str()] = {&n, sec}; for (const Node &c : n.children) indexNode(c, sec); }
static std::string lastErr;
static double rv(const std::string &j) { size_t p = j.find("\"value\":"); return p == std::string::npos ? NAN : strtod(j.c_str() + p + 8, nullptr); }   // ArduinoJson keeps 0.2 as a float; the app (JS) reads the text as a double
/** The POST rules of route.ts for an active case. Returns true when the app would take the message. */
static bool appAccepts(const std::string &js) {
  JsonDocument d; if (deserializeJson(d, js.c_str())) { lastErr = "not JSON"; return false; }
  JsonObject c = d["cursor"];
  auto bad = [&](const char *m) { lastErr = m; return false; };
  const char *scr = c["screen"] | "";
  static const char *S[] = {"home", "list", "confirm", "offset", "saved", "no_case"}; bool ok = false; for (auto s : S) if (!strcmp(s, scr)) ok = true;
  if (!ok) return bad("screen");
  if (!c["seq"].is<double>() || c["seq"].as<double>() < 0 || c["seq"].as<double>() > 9007199254740991.0 || c["seq"].as<double>() != floor(c["seq"].as<double>())) return bad("cursor.seq");
  if (!d["seq"].is<double>() || d["seq"].as<double>() != c["seq"].as<double>()) return bad("top seq");
  bool noCase = !strcmp(scr, "no_case");
  if (d["caseId"].isNull()) { if (!noCase) return bad("caseId null off no_case"); }
  else { const char *cid = d["caseId"] | ""; if (!*cid || strlen(cid) > 120) return bad("caseId"); if (noCase) return bad("no_case with a case id (the app would answer 409)"); }
  if (c["section"].isNull()) { if (!noCase) return bad("The section is not valid (null)"); }
  else if (!sectionIds.count(c["section"] | "")) return bad("section not one of the nine");
  JsonArray p = c["path"]; if (p.size() > 8) return bad("path length");
  for (JsonVariant v : p) { const char *s = v | ""; if (!*s || strlen(s) > 120 || !idx.count(s)) return bad("path id not in the menu"); }
  const char *item = c["item"].isNull() ? nullptr : (const char *)c["item"];
  if (item && (!*item || strlen(item) > 120 || !idx.count(item))) return bad("item not in the menu");
  if (!c["value"].isNull() && !c["value"].is<double>()) return bad("value type");
  if (!c["unit"].isNull() && (!c["unit"].is<const char *>() || strlen(c["unit"] | "") > 24)) return bad("unit type");
  int off = c["offsetMin"] | -1; if (off != 0 && off != 2 && off != 5 && off != 10) return bad("offsetMin");
  if (noCase) return true;
  if (item) {
    const Held &h = idx[item];
    if (std::string(c["section"] | "") != h.section) return bad("section is not the item's section");
    bool adj = h.node->kind == Node::ADJUST;
    if (!c["value"].isNull()) { bool in = false; if (adj) for (double o : h.node->exact) if (o == rv(js)) in = true; if (!in) return bad("value not one the item offers"); }
    if (!c["unit"].isNull() && !(adj && std::string(c["unit"] | "") == h.node->unit_label.c_str())) return bad("unit not the item's");
  } else if (!c["value"].isNull() || !c["unit"].isNull()) return bad("value or unit without item");
  return true;
}
static Menu menu; static nav::State st; static int64_t NOW = 1795600800000LL;
static uint64_t SEQ = 1000;
static std::set<std::string> seen; static int rejected = 0;
static std::string current() { return buildJson(++SEQ, std::string(menu.caseId.c_str()), fromNav(st)); }
static bool check(const char *tag) {
  std::string j = current();
  if (appAccepts(j)) { seen.insert(j.substr(j.find("\"cursor\":{"))); return true; }
  rejected++; printf("  REJECT [%s] %s: %s\n", tag, lastErr.c_str(), j.c_str()); return false;
}
static void in(nav::Input::Type t, int dir = 0, int index = 0, const char *s = "") { nav::Input i; i.type = t; i.dir = dir; i.index = index; i.s = s; nav::step(st, i, NOW); NOW += 60; }
int main() {
  std::ifstream f("menu_preview.json"); std::stringstream ss; ss << f.rdbuf(); std::string txt = ss.str();
  if (txt.empty() || !loadMenu(txt.c_str(), menu)) { printf("fixture load failed\n"); return 2; }
  for (const Node &n : menu.home) { sectionIds.insert(n.id.c_str()); indexNode(n, n.id.c_str()); }
  st = nav::initial(&menu, 330, 0);
  CHECK(menu.home.size() == 9 && idx.size() > 40, "fixture: nine sections, the real menu tree indexed");
  // R1: save from a drug, then the Result screen
  in(nav::Input::PRESS); CHECK(check("list"), "section list accepted");
  in(nav::Input::PRESS); CHECK(check("confirm"), "confirm accepted");   // first row after Back
  in(nav::Input::PRESS);
  { JsonDocument d; deserializeJson(d, current().c_str()); CHECK(d["cursor"]["screen"] == "saved", "a press on Confirm stores and shows the Result screen"); CHECK(!d["cursor"]["section"].isNull() && d["cursor"]["section"] == "drugs", "R1: saved carries the current section"); }
  CHECK(check("saved"), "R1: saved accepted by the app rules");
  // R1: a case change notice
  { nav::State s2 = nav::initial(&menu, 330, 0); s2.mode.kind = nav::Mode::NOTICE; s2.mode.text = "Case changed"; JsonDocument d; std::string j = buildJson(1, menu.caseId.c_str(), fromNav(s2)); CHECK(appAccepts(j), "R1: 'Case changed' notice accepted (section set)"); }
  // R2: the Case section list, every row
  st = nav::initial(&menu, 330, 0);
  String cs = nav::caseSection(menu); CHECK(cs.length() > 0, "the menu has a Case section with a Last row");
  { int guard = 0; while (std::string(menu.home[st.mode.i].id.c_str()) != cs.c_str() && guard++ < 20) in(nav::Input::TURN, 1); }
  in(nav::Input::PRESS); bool sawNullRow = false, allOk = true; int rows = 0;
  for (int k = 0; k < 12; k++) {
    allOk &= check("case list");
    JsonDocument d; deserializeJson(d, current().c_str()); if (d["cursor"]["item"].isNull()) sawNullRow = true;
    if (d["cursor"]["item"] == "last" || d["cursor"]["item"] == "case") allOk = false;
    in(nav::Input::TURN, 1); rows++;
  }
  CHECK(allOk && sawNullRow, "R2: every row of the Case list is accepted; rows without a menu id send item null");
  // Every drug option and every offset
  int combos = 0;
  for (auto &kv : idx) {
    const Node &n = *kv.second.node; if (n.kind != Node::ADJUST && n.kind != Node::ENTRY) continue;
    st = nav::initial(&menu, 330, 0);
    int guard = 0; while (std::string(menu.home[st.mode.i].id.c_str()) != kv.second.section && guard++ < 20) in(nav::Input::TURN, 1);
    in(nav::Input::PRESS);
    guard = 0; while (guard++ < 400) { JsonDocument d; deserializeJson(d, current().c_str()); if (d["cursor"]["item"] == kv.first.c_str()) break; in(nav::Input::TURN, 1); }
    in(nav::Input::PRESS);
    int opts = n.kind == Node::ADJUST ? (int)n.options.size() : 1;
    for (int o = 0; o < opts + 1; o++) { check("confirm"); combos++; in(nav::Input::TURN, 1); }
    in(nav::Input::HOLD);
    for (int o = 0; o < 5; o++) { check("offset"); combos++; in(nav::Input::TURN, 1); }
  }
  CHECK(rejected == 0, "all confirm and offset cursors over every adjust and entry item are accepted");
  printf("  walked %d confirm/offset positions\n", combos);
  // fuzz
  srand(4242); st = nav::initial(&menu, 330, 0); NOW = 1795600800000LL; int fuzzRej = 0;
  for (int k = 0; k < 60000; k++) {
    int r = rand() % 12;
    if (r < 4) in(nav::Input::TURN, rand() % 2 ? 1 : -1); else if (r < 6) in(nav::Input::PRESS); else if (r == 6) in(nav::Input::HOLD);
    else if (r == 7) in(nav::Input::TAP, 0, rand() % 5); else if (r == 8) { const char *w[] = {"left", "right", "up", "down"}; in(nav::Input::SWIPE, 0, 0, w[rand() % 4]); }
    else if (r == 9) { const char *b[] = {"save", "back", "step:50", "step:-50", "undo"}; in(nav::Input::BUTTON, 0, 0, b[rand() % 5]); }
    else { NOW += rand() % 4000; nav::Input t; t.type = nav::Input::TICK; nav::step(st, t, NOW); }
    if (!check("fuzz")) { if (++fuzzRej > 5) break; }
  }
  CHECK(fuzzRej == 0, "60000 random inputs: every cursor accepted by the app rules");
  printf("  distinct cursors seen: %zu\n", seen.size());
  // R3: no_case
  { nav::State s2 = nav::initial(&menu, 330, 0); s2.noCase = true; std::string j = buildJson(1, menu.caseId.c_str(), fromNav(s2)); JsonDocument d; deserializeJson(d, j.c_str());
    CHECK(d["caseId"].isNull() && d["cursor"]["screen"] == "no_case" && d["cursor"]["section"].isNull() && appAccepts(j), "R3: no_case goes out with caseId null and is accepted"); }
  // R4: exact doses
  { double xs[] = {7.5, 0.1 + 0.2, 1.0000001234, 12.345678901234, 0.3}; bool ok = true; for (double x : xs) { std::string o; jnum(o, x); if (strtod(o.c_str(), nullptr) != x) ok = false; }
    std::string a; jnum(a, 7.5); std::string b; jnum(b, 15); CHECK(ok && a == "7.5" && b == "15", "R4: non-integers read back as exactly the same double; plain doses stay short"); }
  // R5: seq keeps rising across reboots
  { Tracker t; t.observe(Cur()); uint64_t s1 = t.nextSeq(1795600800000ULL); t.commit(0, s1); uint64_t s2 = t.nextSeq(1795600800000ULL); CHECK(s1 == 1795600800000ULL && s2 == s1 + 1, "R5: seq is unix ms, then +1 within the same ms");
    Tracker r; uint64_t s3 = r.nextSeq(1795600800000ULL + 20000); CHECK(s3 > s2 + 100, "R5: a rebooted knob (counter at 0) starts above the old seq"); CHECK(s3 < 9007199254740991ULL, "R5: seq is a safe integer"); }
  printf("contract: %d pass, %d fail\n", passes, fails); printf(fails ? "CONTRACT FAIL\n" : "CONTRACT ALL PASS\n");
  return fails ? 1 : 0;
}
