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
    ok = ok && st.mode.kind == Mode::HOME && st.mode.i == st.sec;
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
      ok = moves == (seq["moves"] | -1) && det == (seq["detents"] | -1) && moves <= 6 && det <= 8;
      why = String(" [moves=") + moves + " detents=" + det + "]";
    }
  }
  String d;
  for (auto &e : effs) d += effStr(e) + "; ";
  if (!effs.empty()) { d.remove(d.length() - 2); }
  report(c, ok, name, d + why);
}

// section helpers: the Home cursor goes to a section by the shortest way round the ring (turns)
static int secIdx(const Menu &m, const char *id) { for (size_t k = 0; k < m.home.size(); k++) if (m.home[k].id == id) return (int)k; return -1; }
static void toSection(State &st, const Menu &m, const char *id) {
  int n = (int)m.home.size(), d = (((secIdx(m, id) - st.mode.i) % n) + n) % n;
  Input t; t.type = Input::TURN; t.dir = d <= n - d ? 1 : -1;
  for (int k = 0; k < (d <= n - d ? d : n - d); k++) step(st, t, NOW);
}
static const char *FENT[] = {"press", "turn+", "turn+", "press", "press", nullptr};  // Drugs, Fentanyl, Confirm, store

// extra checks of rules the golden file does not carry (refresh, undo window at input time, steps, G0, case confirm, the nine-section Home)
static void extras(const Menu &gen, Counts &c) {
  auto in = [](Input::Type t) { Input i; i.type = t; return i; };
  auto W = [](const char *w) { return parseWord(w); };
  auto play = [&](State &st, std::initializer_list<const char *> ws, int64_t now = NOW) { for (const char *w : ws) step(st, W(w), now); };
  {  // the tree: nine sections in the fixed order with the nine Tabler icons
    static const char *ID[] = {"drugs", "case", "blood", "problem", "position", "fluids", "urine", "bloodloss", "events"};
    static const char *IC[] = {"pill", "clipboard-list", "droplet", "alert-triangle", "bed", "bottle", "flask", "ripple", "flag"};
    bool ok = gen.v == 2 && gen.home.size() == 9;
    for (int k = 0; ok && k < 9; k++) ok = gen.home[k].kind == Node::SECTION && gen.home[k].id == ID[k] && gen.home[k].icon == IC[k] && gen.home[k].direct == (k == 6 || k == 7);
    State st = initial(&gen, fixtureCases()); Screen s = screen(st);
    ok = ok && s.sections.size() == 9 && s.sections[0].selected && !s.hasValue && st.mode.i == 0;
    report(c, ok, "ext: Home is nine sections in order with icons, index 0 = Drugs", String(gen.home.size()));
  }
  {  // Home turn wraps; swipe right = next, left = previous, wrap, never stores
    State st = initial(&gen, fixtureCases());
    step(st, W("turn-"), NOW); bool a = st.mode.i == 8;
    step(st, W("turn+"), NOW); bool b = st.mode.i == 0;
    Effect e1 = step(st, W("swipe:left"), NOW); bool l = st.mode.i == 8;
    Effect e2 = step(st, W("swipe:right"), NOW); step(st, W("swipe:right"), NOW); bool r = st.mode.i == 1;
    report(c, a && b && l && r && !e1.kind && !e2.kind, "ext: Home turn wraps; swipe left/right = previous/next section", String(a) + String(b) + String(l) + String(r));
  }
  {  // a press on Urine total / Blood loss opens the Confirm of the total at once; Back and swipe right go straight back to Home on that section
    State st = initial(&gen, fixtureCases());
    toSection(st, gen, "bloodloss"); Screen h = screen(st);
    bool so = h.hasValue && h.value == "so far 250 mL";
    step(st, W("press"), NOW);
    bool conf = st.mode.kind == Mode::CONFIRM && screen(st).value == "Estimated blood loss, 250 mL";
    step(st, W("swipe:right"), NOW); bool back1 = st.mode.kind == Mode::HOME && st.mode.i == 7;
    step(st, W("press"), NOW); step(st, W("button:back"), NOW); bool back2 = st.mode.kind == Mode::HOME && st.mode.i == 7;
    State u = initial(&gen, fixtureCases()); toSection(u, gen, "urine");
    bool uo = screen(u).hasValue && screen(u).value == "so far 0 mL";
    step(u, W("tap:6"), NOW); bool uc = u.mode.kind == Mode::CONFIRM;
    State d = initial(&gen, fixtureCases()); bool nov = !screen(d).hasValue;
    report(c, so && conf && back1 && back2 && uo && uc && nov, "ext: loss totals: 'so far N mL' on Home, press opens Confirm, Back returns to Home", h.value + " / " + screen(u).value);
  }
  {  // result window: any input after 10 s only leaves, hold does not undo
    State st = initial(&gen, fixtureCases());
    for (const char **w = FENT; *w; w++) step(st, W(*w), NOW);
    Effect e = step(st, W("hold"), NOW + RESULT_MS + 1);
    report(c, e.kind == Effect::NONE && st.mode.kind == Mode::HOME && st.mode.i == 0, "ext: hold after 10 s leaves, does not undo", effStr(e));
  }
  {  // Home returns to the section last entered: store, tick timeout, undo (Blood = section 2)
    State a = initial(&gen, fixtureCases());
    play(a, {"turn+", "turn+", "press", "press", "press"});
    step(a, in(Input::TICK), NOW + RESULT_MS);
    bool timeout = a.mode.kind == Mode::HOME && a.mode.i == 2 && a.sec == 2;
    State b = initial(&gen, fixtureCases());
    play(b, {"turn+", "turn+", "press", "press", "press"});
    Effect e = step(b, W("hold"), NOW + 500);
    bool undo = e.kind == Effect::UNDO && b.mode.kind == Mode::HOME && b.mode.i == 2;
    State d = initial(&gen, fixtureCases());
    play(d, {"turn+", "turn+", "press", "press", "press"}); step(d, W("tap:-1"), NOW);
    bool leave = d.mode.kind == Mode::HOME && d.mode.i == 2;
    State f = initial(&gen, fixtureCases());
    for (const char **w = FENT; *w; w++) step(f, W(*w), NOW);
    step(f, in(Input::TICK), NOW + RESULT_MS);
    report(c, timeout && undo && leave && f.mode.i == 0, "ext: Home returns to the section last entered (timeout, undo, leave); Drugs = 0", String(timeout) + String(undo) + String(leave));
  }
  {  // A9 F2: swipe right or a knob hold from Last / Switch case returns to the Case list with the cursor on that row; touchHold does nothing there
    State st = initial(&gen, fixtureCases());
    play(st, {"turn+", "press", "press"});  // Case section, Last 5 entries
    bool inLast = st.mode.kind == Mode::LAST;
    step(st, W("touchhold"), NOW); bool th = st.mode.kind == Mode::LAST;
    step(st, W("swipe:right"), NOW); bool a = st.mode.kind == Mode::LIST && st.mode.path.size() == 1 && st.mode.path[0] == "case" && st.mode.i == 1 && st.sec == 1;
    play(st, {"turn+", "press"});  // Switch case
    bool inCase = st.mode.kind == Mode::CASE;
    step(st, W("hold"), NOW); bool b = st.mode.kind == Mode::LIST && st.mode.i == 2;
    play(st, {"press", "swipe:right"}); bool c2 = st.mode.kind == Mode::LIST && st.mode.i == 2;
    report(c, inLast && th && a && inCase && b && c2, "ext: A9 F2 leaving Last / Case returns to the Case list on that row", String(inLast) + String(th) + String(a) + String(inCase) + String(b) + String(c2));
  }
  {  // menu refresh keeps the Result, its undo window and the arm
    State st = initial(&gen, fixtureCases());
    play(st, {"tap:0", "tap:3", "button:save", "button:undo"});
    int64_t until = st.mode.until, arm = st.mode.arm;
    Input m; m.type = Input::MENU; m.menu = &gen;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::RESULT && st.mode.until == until && st.mode.arm == arm && arm != 0, "ext: refresh keeps Result, until and arm", "ok");
  }
  {  // refresh keeps the Home cursor on the same section id
    Menu less = gen; less.home.erase(less.home.begin());
    State st = initial(&gen, fixtureCases());
    step(st, W("turn+"), NOW); step(st, W("turn+"), NOW);  // Blood (index 2)
    Input m; m.type = Input::MENU; m.menu = &less;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::HOME && st.mode.i == 1 && less.home[1].id == "blood", "ext: refresh keeps cursor by section id (2 -> 1)", String("i=") + st.mode.i);
  }
  {  // refresh keeps Confirm and the chosen value
    Menu less = gen; less.home[0].children.erase(less.home[0].children.begin());
    State st = initial(&gen, fixtureCases());
    play(st, {"press", "turn+", "turn+", "press", "turn-"});
    String before = screen(st).value;
    Input m; m.type = Input::MENU; m.menu = &less;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::CONFIRM && screen(st).value == before, "ext: refresh keeps Confirm and its value", before);
  }
  {  // step buttons on the loss total: -50 clamps at the first option (250), +250 = 500
    State st = initial(&gen, fixtureCases());
    toSection(st, gen, "bloodloss"); step(st, W("press"), NOW);
    step(st, W("button:step:-50"), NOW); String a = screen(st).value;
    step(st, W("button:step:250"), NOW); String b = screen(st).value;
    Effect e = step(st, W("button:save"), NOW);
    report(c, a.indexOf("250") >= 0, "ext: step -50 clamps at the first option", a);
    report(c, b.indexOf("500") >= 0 && e.kind == Effect::STORE, "ext: step +250 then Save", b + " -> " + effStr(e));
    report(c, screen(st).buttons.size() == 1 && screen(st).ring == 2, "ext: Result screen has Undo and amber ring", "ok");
  }
  {  // a tap on an entry opens Confirm with Save and does not store; lists carry the section icon
    State st = initial(&gen, fixtureCases());
    step(st, W("tap:8"), NOW); Screen l = screen(st);
    Effect e = step(st, W("tap:1"), NOW);
    Screen s = screen(st);
    report(c, l.title == "Events" && l.icon == "flag" && e.kind == Effect::NONE && st.mode.kind == Mode::CONFIRM && s.buttons.size() == 2 && s.buttons[0].id == "save", "ext: G1 tap on entry opens Confirm with Save; list shows section icon and name", l.title + " " + l.icon + " / " + s.value);
  }
  {  // case switch needs a second press; press twice emits switch_case; other case stays loading until a menu
    State st = initial(&gen, fixtureCases());
    play(st, {"turn+", "press", "turn+", "press"});  // Case section, Switch case, the case list
    Effect e0 = step(st, W("press"), NOW);
    step(st, W("turn+"), NOW);
    Effect e1 = step(st, W("press"), NOW);
    Effect e2 = step(st, W("press"), NOW);
    report(c, e0.kind == Effect::NONE && e1.kind == Effect::NONE && e2.kind == Effect::SWITCH_CASE && e2.caseId == "other" && st.mode.kind == Mode::LOADING, "ext: case switch needs a second press", effStr(e2));
  }
  {  // Last: tap an entry -> CancelConfirm; press emits undo; Keep does not
    State st = initial(&gen, fixtureCases());
    for (const char **w = FENT; *w; w++) step(st, W(*w), NOW);  // store seq 1
    step(st, W("tap:-1"), NOW);  // leave Result
    play(st, {"tap:1", "tap:1"});  // Case section, Last 5 entries
    step(st, W("press"), NOW);  // choose first -> cancel
    Effect keep = step(st, W("button:keep"), NOW);
    step(st, W("press"), NOW);
    Effect e = step(st, W("press"), NOW);
    report(c, keep.kind == Effect::NONE && e.kind == Effect::UNDO && e.seq == 1, "ext: Last -> CancelConfirm: Keep none, press undoes", effStr(e));
  }
  {  // amendment (1): a touch long-press only opens Offset where a knob hold would; it never undoes, cancels, leaves or switches
    State st = initial(&gen, fixtureCases());
    play(st, {"tap:8", "tap:1"});
    Effect a = step(st, W("touchhold"), NOW);
    bool openedOffset = st.mode.kind == Mode::OFFSET && a.kind == Effect::NONE;
    Effect b = step(st, W("touchhold"), NOW);
    bool stayed = st.mode.kind == Mode::OFFSET && b.kind == Effect::NONE;  // inside Offset it does nothing (knob hold would go back)
    State s2 = initial(&gen, fixtureCases());
    for (const char **w = FENT; *w; w++) step(s2, W(*w), NOW);  // stored: Result
    Effect u = step(s2, W("touchhold"), NOW + 100);
    bool res = s2.mode.kind == Mode::RESULT && u.kind == Effect::NONE && !s2.done[0].undone;
    State s3 = initial(&gen, fixtureCases());
    play(s3, {"turn+", "press", "turn+", "press", "press", "turn+", "press"});  // case row asked to switch
    Effect sw = step(s3, W("touchhold"), NOW);
    bool noSwitch = sw.kind == Effect::NONE && s3.mode.kind == Mode::CASE;
    State s4 = initial(&gen, fixtureCases()); step(s4, W("touchhold"), NOW);  // on Home it does nothing
    report(c, openedOffset && stayed && res && noSwitch && s4.mode.kind == Mode::HOME, "ext: touchHold opens Offset only; never undo/cancel/switch", String(openedOffset) + String(stayed) + String(res) + String(noSwitch));
  }
  {  // amendment (2): a menu for another case only while a confirmed switch to it loads; stale request ids dropped; the new case starts on Drugs
    Menu oth = gen; oth.caseId = "other"; oth.caseLabel = "other case";
    State st = initial(&gen, fixtureCases());
    Input m; m.type = Input::MENU; m.menu = &oth;
    step(st, m, NOW);
    bool ignored1 = st.menu == &gen;
    play(st, {"turn+", "press", "turn+", "press", "press", "turn+", "press"});
    Effect e = step(st, W("press"), NOW);
    bool loading = e.kind == Effect::SWITCH_CASE && st.mode.kind == Mode::LOADING && e.req > 0;
    Input stale = m; stale.req = e.req + 7;
    step(st, stale, NOW);
    bool staleDropped = st.menu == &gen && st.mode.kind == Mode::LOADING;
    Menu wrong = gen; wrong.caseId = "third";
    Input w3 = m; w3.menu = &wrong; w3.req = e.req; step(st, w3, NOW);
    bool wrongDropped = st.menu == &gen && st.mode.kind == Mode::LOADING;
    Input ok = m; ok.req = e.req; step(st, ok, NOW);
    bool taken = st.menu == &oth && st.mode.kind == Mode::HOME && st.mode.i == 0 && st.sec == 0;
    report(c, ignored1 && loading && staleDropped && wrongDropped && taken, "ext: other-case menu only while its switch loads; stale req dropped; new case at Home 0", String(ignored1) + String(loading) + String(staleDropped) + String(wrongDropped) + String(taken));
  }
  {  // amendment (3): an open Confirm keeps its node; if the item vanished: press/hold/swipe right go Back, turn/touchHold/Save do nothing
    Menu bare = gen; bare.home.clear();
    auto gone = [&]() { State st = initial(&gen, fixtureCases());
      play(st, {"tap:8", "tap:1"});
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
  {  // A9 F3: swipe up/down on Home moves one section (up = previous, down = next), wraps, never stores; lists keep the 5-row page
    State st = initial(&gen, fixtureCases());
    Effect e1 = step(st, W("swipe:up"), NOW); bool a = st.mode.i == 8;
    Effect e2 = step(st, W("swipe:down"), NOW); Effect e3 = step(st, W("swipe:down"), NOW); bool b = st.mode.i == 1;
    State l = initial(&gen, fixtureCases()); play(l, {"press", "swipe:up"}); bool pg = st.mode.kind == Mode::HOME && l.mode.kind == Mode::LIST && l.mode.i == 6;
    report(c, a && b && pg && !e1.kind && !e2.kind && !e3.kind, "ext: A9 F3 Home swipe up/down moves one section; lists page by 5", String(a) + String(b) + String(pg));
  }
  {  // A9 F4: a press on a list entry opens its Confirm and stores nothing; a second press stores
    State st = initial(&gen, fixtureCases());
    step(st, W("tap:8"), NOW);
    Effect e1 = step(st, W("press"), NOW); bool conf = st.mode.kind == Mode::CONFIRM && e1.kind == Effect::NONE && st.seq == 0;
    Effect e2 = step(st, W("press"), NOW);
    report(c, conf && e2.kind == Effect::STORE && st.mode.kind == Mode::RESULT, "ext: A9 F4 press on a list entry opens Confirm, second press stores", effStr(e2));
  }
  {  // A9 B1: a menu refresh updates the screen an Offset returns to; an Offset over a gone Confirm or a gone list row never stores and never crashes
    Menu bare = gen; bare.home.clear();
    Input mb; mb.type = Input::MENU; mb.menu = &bare;
    State a = initial(&gen, fixtureCases()); play(a, {"tap:8", "tap:1", "hold"});  // Offset over Confirm
    bool off1 = a.mode.kind == Mode::OFFSET; step(a, mb, NOW + 10);
    Effect ea = step(a, W("press"), NOW + 20); bool a1 = !ea.kind && a.mode.kind == Mode::CONFIRM && a.mode.gone && a.seq == 0;
    State b = initial(&gen, fixtureCases()); play(b, {"tap:8", "tap:1", "hold"}); step(b, mb, NOW + 10);
    Effect eb = step(b, W("button:save"), NOW + 20); bool b1 = !eb.kind && b.mode.kind == Mode::CONFIRM && b.mode.gone;
    State d = initial(&gen, fixtureCases()); play(d, {"tap:8", "hold"});  // Offset opened from the Events list row (src set)
    bool off2 = d.mode.kind == Mode::OFFSET && d.mode.hasSrc; step(d, mb, NOW + 10);
    Effect ed = step(d, W("press"), NOW + 20); bool d1 = !ed.kind && d.mode.kind == Mode::HOME && d.seq == 0;
    report(c, off1 && a1 && b1 && off2 && d1, "ext: A9 B1 Offset follows menu refresh; over a gone Confirm or list it never stores", String(off1) + String(a1) + String(b1) + String(off2) + String(d1));
  }
  {  // A9b: an Offset opened from a list row whose entry vanishes cannot store; the row kept still stores
    Menu noRow = gen; noRow.home[8].children.erase(noRow.home[8].children.begin());  // Induction gone, Events list stays
    Input mr; mr.type = Input::MENU; mr.menu = &noRow;
    State a = initial(&gen, fixtureCases()); play(a, {"tap:8", "hold"}); step(a, mr, NOW + 10);
    Effect ea = step(a, W("press"), NOW + 20); bool a1 = !ea.kind && a.mode.kind == Mode::LIST && a.mode.path.size() == 1 && a.seq == 0;
    State b = initial(&gen, fixtureCases()); play(b, {"tap:8", "hold"}); step(b, mr, NOW + 10);
    Effect eb = step(b, W("button:save"), NOW + 20); bool b1 = !eb.kind && b.mode.kind == Mode::LIST && b.seq == 0;
    Input same; same.type = Input::MENU; same.menu = &gen;
    State k = initial(&gen, fixtureCases()); play(k, {"tap:8", "hold"}); step(k, same, NOW + 10);
    Effect ek = step(k, W("press"), NOW + 20); bool k1 = ek.kind == Effect::STORE && k.mode.kind == Mode::RESULT;
    Menu noEv = gen; noEv.home[8].children.clear();  // the whole Events list is empty
    Input me; me.type = Input::MENU; me.menu = &noEv;
    State z = initial(&gen, fixtureCases()); play(z, {"tap:8", "hold"}); step(z, me, NOW + 10);
    Effect ez = step(z, W("press"), NOW + 20); bool z1 = !ez.kind && z.seq == 0 && z.mode.kind != Mode::OFFSET && z.mode.kind != Mode::RESULT;
    report(c, a1 && b1 && k1 && z1, "ext: A9b Offset from a vanished list row cannot store; a kept row stores", String(a1) + String(b1) + String(k1) + String(z1));
  }
  {  // A9 F1: back from a vanished Confirm goes to the nearest list level that still exists, never an empty list
    Menu noMore = gen; { auto &ch = noMore.home[8].children; ch.pop_back(); }  // More (last child of Events) gone
    Input mm; mm.type = Input::MENU; mm.menu = &noMore;
    State st = initial(&gen, fixtureCases());
    play(st, {"tap:8", "tap:6", "tap:1"});  // Events, More, first More entry -> Confirm
    bool conf = st.mode.kind == Mode::CONFIRM && st.mode.path.size() == 2;
    step(st, mm, NOW + 10); bool gone = st.mode.gone;
    Effect e = step(st, W("press"), NOW + 20);
    bool back = !e.kind && st.mode.kind == Mode::LIST && st.mode.path.size() == 1 && st.mode.path[0] == "events" && st.mode.i == 1;
    report(c, conf && gone && back, "ext: A9 F1 vanished Confirm goes to the nearest list level that exists", String(conf) + String(gone) + String(back));
  }
  {  // amendment (4): leaving Confirm is labelled Back; Cancel entry only voids
    State st = initial(&gen, fixtureCases());
    play(st, {"tap:8", "tap:1"});
    Screen s = screen(st);
    bool back = s.buttons.size() == 2 && s.buttons[1].id == "back" && s.buttons[1].label == "Back";
    report(c, back, "ext: Confirm leave button reads Back", s.buttons.size() > 1 ? s.buttons[1].label : String("-"));
  }
}

// swipe-only fuzz: from many reachable modes, random swipes must never emit store/undo/switch nor change seq/done
static const char *PREFIX[][8] = {
  {nullptr}, {"tap:8", nullptr}, {"tap:0", nullptr}, {"tap:0", "tap:3", nullptr}, {"tap:8", "tap:1", nullptr},
  {"tap:8", "hold", nullptr}, {"tap:0", "tap:3", "button:save", nullptr}, {"tap:7", nullptr},
  {"tap:0", "tap:3", "button:save", "tap:-1", "tap:1", "tap:1", nullptr},          // Last
  {"tap:0", "tap:3", "button:save", "tap:-1", "tap:1", "tap:1", "tap:0", nullptr},  // CancelConfirm
  {"tap:1", "tap:2", nullptr}, {"tap:1", "tap:2", "tap:1", nullptr}, {"tap:0", "tap:3", "button:save", "button:undo", nullptr},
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
