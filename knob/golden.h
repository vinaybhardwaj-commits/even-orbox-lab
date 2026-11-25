// On-device golden runner and swipe fuzz for nav.h. Replays ref/golden.json (embedded in golden_data.h) through the C++ nav.
#pragma once
#include "nav.h"
#include "golden_data.h"

namespace golden {
using namespace nav;

static const int64_t NOW = 1795600800000LL;  // 2026-11-25T10:00:00Z, as nav.test.mjs

static bool jeq(JsonVariantConst a, JsonVariantConst b) {
  if (a.is<JsonObjectConst>()) {
    if (!b.is<JsonObjectConst>()) return false;
    JsonObjectConst x = a.as<JsonObjectConst>(), y = b.as<JsonObjectConst>();
    if (x.size() != y.size()) return false;
    for (JsonPairConst kv : x) { JsonVariantConst o = y[kv.key()]; if (o.isNull() || !jeq(kv.value(), o)) return false; }
    return true;
  }
  if (a.is<JsonArrayConst>()) {
    if (!b.is<JsonArrayConst>()) return false;
    JsonArrayConst x = a.as<JsonArrayConst>(), y = b.as<JsonArrayConst>();
    if (x.size() != y.size()) return false;
    for (size_t k = 0; k < x.size(); k++) if (!jeq(x[k], y[k])) return false;
    return true;
  }
  if (a.is<const char *>()) return b.is<const char *>() && !strcmp(a.as<const char *>(), b.as<const char *>());
  if (a.is<bool>() && !a.is<double>()) return b.is<bool>() && a.as<bool>() == b.as<bool>();
  if (a.is<double>()) return b.is<double>() && a.as<double>() == b.as<double>();
  return a.isNull() && b.isNull();
}
static bool bodyEq(const String &a, const String &b) {
  JsonDocument x, y;
  if (deserializeJson(x, a, DeserializationOption::NestingLimit(32)) || deserializeJson(y, b, DeserializationOption::NestingLimit(32))) return false;
  return jeq(x.as<JsonVariantConst>(), y.as<JsonVariantConst>());
}

static Input parseWord(const String &w) {
  Input in;
  if (w == "turn+") { in.type = Input::TURN; in.dir = 1; }
  else if (w == "turn-") { in.type = Input::TURN; in.dir = -1; }
  else if (w == "press") in.type = Input::PRESS;
  else if (w == "hold") in.type = Input::HOLD;
  else if (w == "touchhold" || w == "touchHold") in.type = Input::TOUCH_HOLD;
  else if (w.startsWith("tap:")) { in.type = Input::TAP; in.index = w.substring(4).toInt(); }
  else if (w.startsWith("swipe:")) { in.type = Input::SWIPE; in.s = w.substring(6); }
  else if (w.startsWith("button:")) { in.type = Input::BUTTON; in.s = w.substring(7); }
  else in.type = Input::TICK;
  return in;
}
static std::vector<CaseItem> fixtureCases() { return {{"fixture", "OT fixture, general anaesthesia case"}, {"other", "OT other, knee case"}}; }

static String effStr(const Effect &e) {
  if (e.kind == Effect::STORE) return String("store off=") + e.t_offset_min + " seq=" + e.seq + " body=" + e.body;
  if (e.kind == Effect::UNDO) return String("undo seq=") + e.seq;
  if (e.kind == Effect::SWITCH_CASE) return String("switch_case ") + e.caseId;
  return "none";
}

struct Counts { int pass = 0, fail = 0; };
static void report(Counts &c, bool ok, const String &name, const String &detail) {
  if (ok) c.pass++; else c.fail++;
  Serial.printf("  %s %s -> %s\n", ok ? "PASS" : "FAIL", name.c_str(), detail.c_str());
}

static bool movesOk(JsonArrayConst inputs, bool touch, int goldMoves, int goldDetents, String &why) {
  int moves = 0, det = 0; bool prev = false;
  for (JsonVariantConst v : inputs) {
    String w = v.as<const char *>(); bool t = w.startsWith("turn");
    if (t) det++;
    if (!(t && prev)) moves++;
    prev = t;
  }
  (void)touch;
  why = String("moves=") + moves + " detents=" + det;
  return moves == goldMoves && det == goldDetents;
}

static void runSeq(JsonObjectConst seq, bool touch, const Menu &gen, const Menu &reg, Counts &c) {
  String name = (touch ? "touch: " : "knob:  ") + String(seq["name"].as<const char *>());
  const Menu &menu = String(seq["menu"].as<const char *>()) == "regional" ? reg : gen;
  State st = initial(&menu, fixtureCases(), 330, 0);
  std::vector<Effect> effs;
  for (JsonVariantConst v : seq["inputs"].as<JsonArrayConst>()) {
    Effect e = step(st, parseWord(v.as<const char *>()), NOW);
    if (e.kind != Effect::NONE) effs.push_back(e);
  }
  String why; bool ok = true;
  bool wantUndo = !seq["undo"].isNull();
  if (wantUndo) {
    ok = effs.size() == 2 && effs[0].kind == Effect::STORE && effs[1].kind == Effect::UNDO && effs[1].seq == seq["undo"].as<int>();
    ok = ok && st.mode.kind == Mode::HOME && st.mode.i == 0;
  } else if (!seq["store_then_no_effect"].isNull()) {
    ok = effs.size() == 1 && effs[0].kind == Effect::STORE && st.mode.kind == Mode::RESULT && !st.done.empty() && !st.done[0].undone;
  } else if (!seq["mode_after"].isNull()) {
    String ma = seq["mode_after"].as<const char *>();
    ok = effs.empty() && ma == "offset" && st.mode.kind == Mode::OFFSET;
  } else {
    ok = effs.size() == 1 && effs[0].kind == Effect::STORE && effs[0].t_offset_min == (seq["store"]["t_offset_min"] | 0) &&
         bodyEq(effs[0].body, [&] { String b; serializeJson(seq["store"]["body"], b); return b; }()) && st.mode.kind == Mode::RESULT;
    if (!wantUndo && ok) {
      int moves = 0, det = 0; bool prev = false;
      for (JsonVariantConst v : seq["inputs"].as<JsonArrayConst>()) { bool t = String(v.as<const char *>()).startsWith("turn"); if (t) det++; if (!(t && prev)) moves++; prev = t; }
      ok = moves == (seq["moves"] | -1) && det == (seq["detents"] | -1) && moves <= 4 && det <= 8;
      why = String(" [moves=") + moves + " detents=" + det + "]";
    }
  }
  String d;
  for (auto &e : effs) d += effStr(e) + "; ";
  if (!effs.empty()) { d.remove(d.length() - 2); }
  report(c, ok, name, d + why);
}

// extra checks of rules the golden file does not carry (refresh, undo window at input time, steps, G0, case confirm)
static void extras(const Menu &gen, Counts &c) {
  auto in = [](Input::Type t) { Input i; i.type = t; return i; };
  auto W = [](const char *w) { return parseWord(w); };
  {  // result window: any input after 10 s only leaves, hold does not undo
    State st = initial(&gen, fixtureCases());
    for (const char *w : {"turn+", "turn+", "press", "press"}) step(st, W(w), NOW);
    Effect e = step(st, W("hold"), NOW + RESULT_MS + 1);
    report(c, e.kind == Effect::NONE && st.mode.kind == Mode::HOME && st.mode.i == 0, "ext: hold after 10 s leaves, does not undo", effStr(e));
  }
  {  // tick after 10 s, cursor 0
    State st = initial(&gen, fixtureCases());
    for (const char *w : {"turn+", "turn+", "press", "press"}) step(st, W(w), NOW);
    step(st, in(Input::TICK), NOW + RESULT_MS);
    report(c, st.mode.kind == Mode::HOME && st.mode.i == 0, "ext: timeout returns Home cursor 0", String("mode=") + st.mode.kind + " i=" + st.mode.i);
  }
  {  // store then undo by hold: cursor 0
    State st = initial(&gen, fixtureCases());
    for (const char *w : {"turn+", "turn+", "press", "press"}) step(st, W(w), NOW);
    Effect e = step(st, W("hold"), NOW + 500);
    report(c, e.kind == Effect::UNDO && st.mode.kind == Mode::HOME && st.mode.i == 0, "ext: hold undo, cursor 0", effStr(e));
  }
  {  // menu refresh keeps the Result, its undo window and the arm
    State st = initial(&gen, fixtureCases());
    for (const char *w : {"tap:2", "button:save", "button:undo"}) step(st, W(w), NOW);
    int64_t until = st.mode.until, arm = st.mode.arm;
    Input m; m.type = Input::MENU; m.menu = &gen;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::RESULT && st.mode.until == until && st.mode.arm == arm && arm != 0, "ext: refresh keeps Result, until and arm", "ok");
  }
  {  // refresh keeps the cursor on the same item id
    Menu less = gen; less.home.erase(less.home.begin());
    State st = initial(&gen, fixtureCases());
    step(st, W("turn+"), NOW); step(st, W("turn+"), NOW);  // fentanyl (index 2)
    Input m; m.type = Input::MENU; m.menu = &less;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::HOME && st.mode.i == 1 && less.home[1].id == "drug:fentanyl", "ext: refresh keeps cursor by item id (2 -> 1)", String("i=") + st.mode.i);
  }
  {  // refresh keeps Confirm and the chosen value
    Menu less = gen; less.home.erase(less.home.begin());
    State st = initial(&gen, fixtureCases());
    for (const char *w : {"turn+", "turn+", "press", "turn-"}) step(st, W(w), NOW);
    String before = screen(st).value;
    Input m; m.type = Input::MENU; m.menu = &less;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::CONFIRM && screen(st).value == before, "ext: refresh keeps Confirm and its value", before);
  }
  {  // step buttons on the loss total: -50 snaps (250 is the first option), +100 = 350, +250 = 500
    State st = initial(&gen, fixtureCases());
    step(st, W("swipe:left"), NOW); step(st, W("tap:19"), NOW);
    step(st, W("button:step:-50"), NOW); String a = screen(st).value;
    step(st, W("button:step:250"), NOW); String b = screen(st).value;
    Effect e = step(st, W("button:save"), NOW);
    report(c, a == "Blood loss total 250 mL" || a.indexOf("250") >= 0, "ext: step -50 clamps at the first option", a);
    report(c, b.indexOf("500") >= 0 && e.kind == Effect::STORE, "ext: step +250 then Save", b + " -> " + effStr(e));
    report(c, screen(st).buttons.size() == 1 && screen(st).ring == 2, "ext: Result screen has Undo and amber ring", "ok");
  }
  {  // a tap on an entry opens Confirm with Save and does not store
    State st = initial(&gen, fixtureCases());
    step(st, W("swipe:left"), NOW); step(st, W("tap:20"), NOW);
    Effect e = step(st, W("tap:1"), NOW);
    Screen s = screen(st);
    report(c, e.kind == Effect::NONE && st.mode.kind == Mode::CONFIRM && s.buttons.size() == 2 && s.buttons[0].id == "save", "ext: G1 tap on entry opens Confirm with Save", s.value);
  }
  {  // case switch needs a second press; press twice emits switch_case; other case stays loading until a menu
    State st = initial(&gen, fixtureCases());
    for (int k = 0; k < 11; k++) step(st, W("turn+"), NOW);  // index 11 = case
    Effect e0 = step(st, W("press"), NOW);
    step(st, W("turn+"), NOW);
    Effect e1 = step(st, W("press"), NOW);
    Effect e2 = step(st, W("press"), NOW);
    report(c, e0.kind == Effect::NONE && e1.kind == Effect::NONE && e2.kind == Effect::SWITCH_CASE && e2.caseId == "other" && st.mode.kind == Mode::LOADING, "ext: case switch needs a second press", effStr(e2));
  }
  {  // Last: tap an entry -> CancelConfirm; press emits undo; Keep does not
    State st = initial(&gen, fixtureCases());
    for (const char *w : {"turn+", "turn+", "press", "press"}) step(st, W(w), NOW);  // store seq 1
    step(st, W("tap:-1"), NOW);  // leave Result
    int last = -1; for (size_t k = 0; k < gen.home.size(); k++) if (gen.home[k].kind == Node::LAST) last = (int)k;
    step(st, W(("tap:" + String(last)).c_str()), NOW);
    step(st, W("press"), NOW);  // choose first -> cancel
    Effect keep = step(st, W("button:keep"), NOW);
    step(st, W("press"), NOW);
    Effect e = step(st, W("press"), NOW);
    report(c, keep.kind == Effect::NONE && e.kind == Effect::UNDO && e.seq == 1, "ext: Last -> CancelConfirm: Keep none, press undoes", effStr(e));
  }
  {  // amendment (1): a touch long-press only opens Offset where a knob hold would; it never undoes, cancels, leaves or switches
    State st = initial(&gen, fixtureCases());
    step(st, W("swipe:left"), NOW); step(st, W("tap:20"), NOW); step(st, W("tap:1"), NOW);
    Effect a = step(st, W("touchhold"), NOW);
    bool openedOffset = st.mode.kind == Mode::OFFSET && a.kind == Effect::NONE;
    Effect b = step(st, W("touchhold"), NOW);
    bool stayed = st.mode.kind == Mode::OFFSET && b.kind == Effect::NONE;  // inside Offset it does nothing (knob hold would go back)
    State s2 = initial(&gen, fixtureCases());
    for (const char *w : {"turn+", "turn+", "press", "press"}) step(s2, W(w), NOW);  // stored: Result
    Effect u = step(s2, W("touchhold"), NOW + 100);
    bool res = s2.mode.kind == Mode::RESULT && u.kind == Effect::NONE && !s2.done[0].undone;
    State s3 = initial(&gen, fixtureCases());
    for (int k = 0; k < 11; k++) step(s3, W("turn+"), NOW);
    step(s3, W("press"), NOW); step(s3, W("turn+"), NOW); step(s3, W("press"), NOW);  // case row asked to switch
    Effect sw = step(s3, W("touchhold"), NOW);
    bool noSwitch = sw.kind == Effect::NONE && s3.mode.kind == Mode::CASE;
    report(c, openedOffset && stayed && res && noSwitch, "ext: touchHold opens Offset only; never undo/cancel/switch", String(openedOffset) + String(stayed) + String(res) + String(noSwitch));
  }
  {  // amendment (2): a menu for another case only while a confirmed switch to it loads; stale request ids dropped
    Menu oth = gen; oth.caseId = "other"; oth.caseLabel = "other case";
    State st = initial(&gen, fixtureCases());
    Input m; m.type = Input::MENU; m.menu = &oth;
    step(st, m, NOW);
    bool ignored1 = st.menu == &gen;
    for (int k = 0; k < 11; k++) step(st, W("turn+"), NOW);
    step(st, W("press"), NOW); step(st, W("turn+"), NOW); step(st, W("press"), NOW);
    Effect e = step(st, W("press"), NOW);
    bool loading = e.kind == Effect::SWITCH_CASE && st.mode.kind == Mode::LOADING && e.req > 0;
    Input stale = m; stale.req = e.req + 7;
    step(st, stale, NOW);
    bool staleDropped = st.menu == &gen && st.mode.kind == Mode::LOADING;
    Menu wrong = gen; wrong.caseId = "third";
    Input w3 = m; w3.menu = &wrong; w3.req = e.req; step(st, w3, NOW);
    bool wrongDropped = st.menu == &gen && st.mode.kind == Mode::LOADING;
    Input ok = m; ok.req = e.req; step(st, ok, NOW);
    bool taken = st.menu == &oth && st.mode.kind == Mode::HOME;
    report(c, ignored1 && loading && staleDropped && wrongDropped && taken, "ext: other-case menu only while its switch loads; stale req dropped", String(ignored1) + String(loading) + String(staleDropped) + String(wrongDropped) + String(taken));
  }
  {  // amendment (3): an open Confirm keeps its node; if the item vanished: press/hold/swipe right go Back, turn/touchHold/Save do nothing
    Menu bare = gen; bare.home.clear();
    auto gone = [&]() { State st = initial(&gen, fixtureCases());
      step(st, W("swipe:left"), NOW); step(st, W("tap:20"), NOW); step(st, W("tap:1"), NOW);
      Input m; m.type = Input::MENU; m.menu = &bare; step(st, m, NOW + 50); return st; };
    State a = gone(); Screen gs = screen(a);
    bool shown = a.mode.kind == Mode::CONFIRM && gs.value == "This item changed, go back" && gs.buttons.size() == 1 && gs.buttons[0].id == "back";
    Effect e1 = step(a, W("turn+"), NOW + 60), e2 = step(a, W("touchhold"), NOW + 70), e3 = step(a, W("button:save"), NOW + 80), e4 = step(a, W("swipe:up"), NOW + 90);
    bool inert = a.mode.kind == Mode::CONFIRM && !e1.kind && !e2.kind && !e3.kind && !e4.kind;
    State b = gone(); Effect p = step(b, W("press"), NOW + 100); bool pressBack = b.mode.kind != Mode::CONFIRM && p.kind == Effect::NONE;
    State h = gone(); Effect hh = step(h, W("hold"), NOW + 100); bool holdBack = h.mode.kind != Mode::CONFIRM && hh.kind == Effect::NONE;
    State r = gone(); step(r, W("swipe:right"), NOW + 100); bool swBack = r.mode.kind != Mode::CONFIRM;
    State k = gone(); step(k, W("button:back"), NOW + 100); bool btnBack = k.mode.kind != Mode::CONFIRM;
    report(c, shown && inert && pressBack && holdBack && swBack && btnBack, "ext: vanished Confirm: press/hold/swipe right/Back go back; turn, touchHold, Save, swipe up do nothing", String(shown) + String(inert) + String(pressBack) + String(holdBack) + String(swBack) + String(btnBack));
  }
  {  // amendment (4): leaving Confirm is labelled Back; Cancel entry only voids
    State st = initial(&gen, fixtureCases());
    step(st, W("swipe:left"), NOW); step(st, W("tap:20"), NOW); step(st, W("tap:1"), NOW);
    Screen s = screen(st);
    bool back = s.buttons.size() == 2 && s.buttons[1].id == "back" && s.buttons[1].label == "Back";
    report(c, back, "ext: Confirm leave button reads Back", s.buttons.size() > 1 ? s.buttons[1].label : String("-"));
  }
}

// swipe-only fuzz: from many reachable modes, random swipes must never emit store/undo/switch nor change seq/done
static const char *PREFIX[][8] = {
  {nullptr}, {"swipe:left", "tap:20", nullptr}, {"tap:2", nullptr}, {"swipe:left", "tap:20", "tap:1", nullptr},
  {"swipe:left", "tap:20", "hold", nullptr}, {"tap:2", "button:save", nullptr}, {"swipe:left", "tap:19", nullptr},
  {"tap:2", "button:save", "tap:-1", "tap:12", nullptr},        // Last (index of 'last' is 12)
  {"tap:2", "button:save", "tap:-1", "tap:12", "tap:0", nullptr},  // CancelConfirm
  {"tap:11", nullptr}, {"tap:11", "tap:1", nullptr}, {"tap:2", "button:save", "button:undo", nullptr},
};
static void fuzz(const Menu &gen, const Menu &reg, int n, Counts &c) {
  const char *dirs[] = {"swipe:left", "swipe:right", "swipe:up", "swipe:down"};
  int swipes = 0, bad = 0, npre = sizeof(PREFIX) / sizeof(PREFIX[0]);
  for (int q = 0; q < n; q++) {
    const Menu &menu = (esp_random() & 1) ? reg : gen;
    State st = initial(&menu, fixtureCases());
    const char **p = PREFIX[q % npre];
    for (int k = 0; p[k]; k++) step(st, parseWord(p[k]), NOW);
    int seq0 = st.seq; size_t done0 = st.done.size(); int undone0 = 0; for (auto &d : st.done) undone0 += d.undone;
    int len = 1 + (esp_random() % 12);
    bool viol = false;
    for (int k = 0; k < len; k++) {
      Effect e = step(st, parseWord(dirs[esp_random() % 4]), NOW + (esp_random() % 9000));
      swipes++;
      if (e.kind != Effect::NONE) viol = true;
    }
    int undone1 = 0; for (auto &d : st.done) undone1 += d.undone;
    if (st.seq != seq0 || st.done.size() != done0 || undone1 != undone0 || st.mode.kind == Mode::LOADING) viol = true;
    if (viol) bad++;
  }
  Serial.printf("  fuzz: %d sequences, %d swipes, %d violations\n", n, swipes, bad);
  report(c, bad == 0, "swipe-only fuzz (no store/undo/cancel/switch)", String(n) + " sequences");
}

static bool loadFixtures(JsonDocument &doc, Menu &gen, Menu &reg) {
  if (deserializeJson(doc, GOLDEN_JSON, DeserializationOption::NestingLimit(32))) return false;
  return loadMenuVar(doc["menus"]["general"], gen) && loadMenuVar(doc["menus"]["regional"], reg);
}

static bool run(bool withFuzz, int fuzzN) {
  JsonDocument doc; Menu gen, reg;
  if (!loadFixtures(doc, gen, reg)) { Serial.println("golden: cannot parse embedded golden.json"); return false; }
  Counts c;
  Serial.printf("GOLDEN v%d: knob sequences %u, touch sequences %u (menus: general %u nodes, regional %u nodes)\n", (int)doc["v"], (unsigned)doc["sequences"].size(),
                (unsigned)doc["touch"]["sequences"].size(), (unsigned)gen.home.size(), (unsigned)reg.home.size());
  Counts k, t, x;
  for (JsonObjectConst s : doc["sequences"].as<JsonArrayConst>()) runSeq(s, false, gen, reg, k);
  for (JsonObjectConst s : doc["touch"]["sequences"].as<JsonArrayConst>()) runSeq(s, true, gen, reg, t);
  extras(gen, x);
  Counts f;
  if (withFuzz) fuzz(gen, reg, fuzzN, f);
  Serial.printf("GOLDEN knob %d/%d PASS, touch %d/%d PASS, extra rules %d/%d PASS%s\n", k.pass, k.pass + k.fail, t.pass, t.pass + t.fail, x.pass, x.pass + x.fail,
                withFuzz ? (String(", fuzz ") + (f.fail == 0 ? "clean" : "FAILED")).c_str() : "");
  bool all = k.fail == 0 && t.fail == 0 && x.fail == 0 && f.fail == 0;
  Serial.println(all ? "GOLDEN ALL PASS" : "GOLDEN FAILED");
  return all;
}
}  // namespace golden
