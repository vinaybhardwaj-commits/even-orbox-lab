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

static String effStr(const Effect &e) {
  if (e.kind == Effect::STORE) return String("store off=") + e.t_offset_min + " seq=" + e.seq + " body=" + e.body;
  if (e.kind == Effect::UNDO) return String("undo seq=") + e.seq;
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
  State st = initial(&menu, 330, 0);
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
    State st = initial(&gen); Screen s = screen(st);
    ok = ok && s.sections.size() == 9 && s.sections[0].selected && !s.hasValue && st.mode.i == 0;
    report(c, ok, "ext: Home is nine sections in order with icons, index 0 = Drugs", String(gen.home.size()));
  }
  {  // Home turn wraps; swipe right = next, left = previous, wrap, never stores
    State st = initial(&gen);
    step(st, W("turn-"), NOW); bool a = st.mode.i == 8;
    step(st, W("turn+"), NOW); bool b = st.mode.i == 0;
    Effect e1 = step(st, W("swipe:left"), NOW); bool l = st.mode.i == 8;
    Effect e2 = step(st, W("swipe:right"), NOW); step(st, W("swipe:right"), NOW); bool r = st.mode.i == 1;
    report(c, a && b && l && r && !e1.kind && !e2.kind, "ext: Home turn wraps; swipe left/right = previous/next section", String(a) + String(b) + String(l) + String(r));
  }
  {  // a press on Urine total / Blood loss opens the Confirm of the total at once; Back and swipe right go straight back to Home on that section
    State st = initial(&gen);
    toSection(st, gen, "bloodloss"); Screen h = screen(st);
    bool so = h.hasValue && h.value == "so far 250 mL";
    step(st, W("press"), NOW);
    bool conf = st.mode.kind == Mode::CONFIRM && screen(st).value == "Estimated blood loss, 250 mL";
    step(st, W("swipe:right"), NOW); bool back1 = st.mode.kind == Mode::HOME && st.mode.i == 7;
    step(st, W("press"), NOW); step(st, W("button:back"), NOW); bool back2 = st.mode.kind == Mode::HOME && st.mode.i == 7;
    State u = initial(&gen); toSection(u, gen, "urine");
    bool uo = screen(u).hasValue && screen(u).value == "so far 0 mL";
    step(u, W("tap:6"), NOW); bool uc = u.mode.kind == Mode::CONFIRM;
    State d = initial(&gen); bool nov = !screen(d).hasValue;
    report(c, so && conf && back1 && back2 && uo && uc && nov, "ext: loss totals: 'so far N mL' on Home, press opens Confirm, Back returns to Home", h.value + " / " + screen(u).value);
  }
  {  // result window: any input after 10 s only leaves, hold does not undo
    State st = initial(&gen);
    for (const char **w = FENT; *w; w++) step(st, W(*w), NOW);
    Effect e = step(st, W("hold"), NOW + RESULT_MS + 1);
    report(c, e.kind == Effect::NONE && st.mode.kind == Mode::HOME && st.mode.i == 0, "ext: hold after 10 s leaves, does not undo", effStr(e));
  }
  {  // Home returns to the section last entered: store, tick timeout, undo (Blood = section 2)
    State a = initial(&gen);
    play(a, {"turn+", "turn+", "press", "press", "press"});
    step(a, in(Input::TICK), NOW + RESULT_MS);
    bool timeout = a.mode.kind == Mode::HOME && a.mode.i == 2 && a.sec == 2;
    State b = initial(&gen);
    play(b, {"turn+", "turn+", "press", "press", "press"});
    Effect e = step(b, W("hold"), NOW + 500);
    bool undo = e.kind == Effect::UNDO && b.mode.kind == Mode::HOME && b.mode.i == 2;
    State d = initial(&gen);
    play(d, {"turn+", "turn+", "press", "press", "press"}); step(d, W("tap:-1"), NOW);
    bool leave = d.mode.kind == Mode::HOME && d.mode.i == 2;
    State f = initial(&gen);
    for (const char **w = FENT; *w; w++) step(f, W(*w), NOW);
    step(f, in(Input::TICK), NOW + RESULT_MS);
    report(c, timeout && undo && leave && f.mode.i == 0, "ext: Home returns to the section last entered (timeout, undo, leave); Drugs = 0", String(timeout) + String(undo) + String(leave));
  }
  {  // A9 F2: swipe right or a knob hold from Last returns to the Case list with the cursor on that row; touchHold does nothing there
    State st = initial(&gen);
    play(st, {"turn+", "press", "turn+", "press"});  // Case section (cursor on the read-only case row), Last 5 entries
    bool inLast = st.mode.kind == Mode::LAST;
    step(st, W("touchhold"), NOW); bool th = st.mode.kind == Mode::LAST;
    step(st, W("swipe:right"), NOW); bool a = st.mode.kind == Mode::LIST && st.mode.path.size() == 1 && st.mode.path[0] == "case" && st.mode.i == 2 && st.sec == 1;
    play(st, {"press"});  // Last again
    bool again = st.mode.kind == Mode::LAST;
    step(st, W("hold"), NOW); bool b = st.mode.kind == Mode::LIST && st.mode.i == 2;
    report(c, inLast && th && a && again && b, "ext: A9 F2 leaving Last returns to the Case list on that row", String(inLast) + String(th) + String(a) + String(again) + String(b));
  }
  {  // menu refresh keeps the Result, its undo window and the arm
    State st = initial(&gen);
    play(st, {"tap:0", "tap:3", "button:save", "button:undo"});
    int64_t until = st.mode.until, arm = st.mode.arm;
    Input m; m.type = Input::MENU; m.menu = &gen;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::RESULT && st.mode.until == until && st.mode.arm == arm && arm != 0, "ext: refresh keeps Result, until and arm", "ok");
  }
  {  // refresh keeps the Home cursor on the same section id
    Menu less = gen; less.home.erase(less.home.begin());
    State st = initial(&gen);
    step(st, W("turn+"), NOW); step(st, W("turn+"), NOW);  // Blood (index 2)
    Input m; m.type = Input::MENU; m.menu = &less;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::HOME && st.mode.i == 1 && less.home[1].id == "blood", "ext: refresh keeps cursor by section id (2 -> 1)", String("i=") + st.mode.i);
  }
  {  // refresh keeps Confirm and the chosen value
    Menu less = gen; less.home[0].children.erase(less.home[0].children.begin());
    State st = initial(&gen);
    play(st, {"press", "turn+", "turn+", "press", "turn-"});
    String before = screen(st).value;
    Input m; m.type = Input::MENU; m.menu = &less;
    step(st, m, NOW + 100);
    report(c, st.mode.kind == Mode::CONFIRM && screen(st).value == before, "ext: refresh keeps Confirm and its value", before);
  }
  {  // step buttons on the loss total: -50 clamps at the first option (250), +250 = 500
    State st = initial(&gen);
    toSection(st, gen, "bloodloss"); step(st, W("press"), NOW);
    step(st, W("button:step:-50"), NOW); String a = screen(st).value;
    step(st, W("button:step:250"), NOW); String b = screen(st).value;
    Effect e = step(st, W("button:save"), NOW);
    report(c, a.indexOf("250") >= 0, "ext: step -50 clamps at the first option", a);
    report(c, b.indexOf("500") >= 0 && e.kind == Effect::STORE, "ext: step +250 then Save", b + " -> " + effStr(e));
    report(c, screen(st).buttons.size() == 1 && screen(st).ring == 2, "ext: Result screen has Undo and amber ring", "ok");
  }
  {  // a tap on an entry opens Confirm with Save and does not store; lists carry the section icon
    State st = initial(&gen);
    step(st, W("tap:8"), NOW); Screen l = screen(st);
    Effect e = step(st, W("tap:1"), NOW);
    Screen s = screen(st);
    report(c, l.title == "Events" && l.icon == "flag" && e.kind == Effect::NONE && st.mode.kind == Mode::CONFIRM && s.buttons.size() == 2 && s.buttons[0].id == "save", "ext: G1 tap on entry opens Confirm with Save; list shows section icon and name", l.title + " " + l.icon + " / " + s.value);
  }
  {  // Last: tap an entry -> CancelConfirm; press emits undo; Keep does not
    State st = initial(&gen);
    for (const char **w = FENT; *w; w++) step(st, W(*w), NOW);  // store seq 1
    step(st, W("tap:-1"), NOW);  // leave Result
    play(st, {"tap:1", "tap:2"});  // Case section, Last 5 entries
    step(st, W("press"), NOW);  // choose first -> cancel
    Effect keep = step(st, W("button:keep"), NOW);
    step(st, W("press"), NOW);
    Effect e = step(st, W("press"), NOW);
    report(c, keep.kind == Effect::NONE && e.kind == Effect::UNDO && e.seq == 1, "ext: Last -> CancelConfirm: Keep none, press undoes", effStr(e));
  }
  {  // amendment (1): a touch long-press only opens Offset where a knob hold would; it never undoes, cancels, leaves or switches
    State st = initial(&gen);
    play(st, {"tap:8", "tap:1"});
    Effect a = step(st, W("touchhold"), NOW);
    bool openedOffset = st.mode.kind == Mode::OFFSET && a.kind == Effect::NONE;
    Effect b = step(st, W("touchhold"), NOW);
    bool stayed = st.mode.kind == Mode::OFFSET && b.kind == Effect::NONE;  // inside Offset it does nothing (knob hold would go back)
    State s2 = initial(&gen);
    for (const char **w = FENT; *w; w++) step(s2, W(*w), NOW);  // stored: Result
    Effect u = step(s2, W("touchhold"), NOW + 100);
    bool res = s2.mode.kind == Mode::RESULT && u.kind == Effect::NONE && !s2.done[0].undone;
    State s3 = initial(&gen);
    play(s3, {"turn+", "press", "press"});  // the read-only case row of the Case section
    Effect sw = step(s3, W("touchhold"), NOW);
    bool noSwitch = sw.kind == Effect::NONE && s3.mode.kind == Mode::LIST;
    State s4 = initial(&gen); step(s4, W("touchhold"), NOW);  // on Home it does nothing
    report(c, openedOffset && stayed && res && noSwitch && s4.mode.kind == Mode::HOME, "ext: touchHold opens Offset only; never undo/cancel/switch", String(openedOffset) + String(stayed) + String(res) + String(noSwitch));
  }
  // ---- A10 / A10b (t4 demo/knob-tree 66c2018): the knob never switches case; the gateway pushes the menu of the OT's active case or no_case ----
  {  // the demo menu says demo: true and carries a demo: case id; the Case section is [read-only case row, Last 5 entries]
    State st = initial(&gen); play(st, {"turn+", "press"});
    Screen sc = screen(st);
    bool rows = sc.items.size() == 3 && sc.items[0].text.indexOf("Back") >= 0 && sc.items[1].text == gen.caseLabel && sc.items[2].text == "Last 5 entries" && st.mode.i == 1 && sc.title == "Case";
    Effect e1 = step(st, W("press"), NOW), e2 = step(st, W("tap:1"), NOW), e3 = step(st, W("hold"), NOW), e4 = step(st, W("touchhold"), NOW);
    bool ro = !e1.kind && !e2.kind && !e3.kind && !e4.kind && st.mode.kind == Mode::LIST;
    report(c, gen.demo && gen.caseId.startsWith("demo:") && rows && ro, "ext: A10 demo menu is demo:true with a demo: id; Case section = read-only case row + Last 5", String(gen.demo) + String(rows) + String(ro));
  }
  {  // no_case: Home says so; only the Case section opens; nothing stores (3000 random inputs); a menu brings the knob back
    State n = initial(&gen); Input nc; nc.type = Input::NO_CASE; step(n, nc, NOW);
    Screen sc = screen(n);
    bool says = sc.title == "No active case" && sc.header == "" && sc.noCase && sc.hint == "waiting for the OR Box";
    bool onlyCase = true;
    for (int k = 0; k < 9; k++) {
      State a = n; a.mode = Mode(); a.mode.kind = Mode::HOME; a.mode.i = k;
      Effect e = step(a, W("press"), NOW);
      bool want = gen.home[k].id == "case";
      if (e.kind != Effect::NONE || (a.mode.kind == Mode::LIST) != want) onlyCase = false;
      State b = n; b.mode = Mode(); b.mode.kind = Mode::HOME; b.mode.i = k;
      step(b, W((String("tap:") + k).c_str()), NOW);
      if ((b.mode.kind == Mode::LIST) != want) onlyCase = false;
    }
    State t = n; step(t, W("turn+"), NOW); bool turns = t.mode.i == 1;
    State cs = n; play(cs, {"turn+", "press"}); Screen cl = screen(cs);
    bool caseRows = cl.items.size() == 3 && cl.items[1].text == "No active case";
    static const char *POOL[] = {"turn+", "turn-", "press", "hold", "touchhold", "tap:0", "tap:1", "tap:2", "tap:3", "swipe:left", "swipe:right", "swipe:up", "swipe:down", "button:save", "button:back", "button:cancel", "button:keep", "button:undo", "button:step:50", "tick"};
    State z = n; int effs = 0;
    for (int k = 0; k < 3000; k++) { Effect e = step(z, W(POOL[esp_random() % 20]), NOW + (int64_t)k * 700); if (e.kind != Effect::NONE) effs++; }
    State back = n; Input m; m.type = Input::MENU; m.menu = &gen; step(back, m, NOW);
    Screen bs = screen(back);
    State g = back; play(g, {"press", "turn+", "turn+", "press", "press"});
    bool restored = !back.noCase && bs.title == "Menu" && g.mode.kind == Mode::RESULT;
    report(c, says && onlyCase && turns && caseRows && effs == 0 && restored, "ext: A10 no_case: Home says so, only Case opens, nothing stores (3000 inputs), a menu restores", String(says) + String(onlyCase) + String(turns) + String(caseRows) + String(effs) + String(restored));
  }
  {  // no_case while a Confirm, an Offset or a deep list is open: dropped, a notice, then Home; a Result keeps its undo
    Input nc; nc.type = Input::NO_CASE;
    State conf = initial(&gen); play(conf, {"press", "turn+", "turn+", "press"});
    State off = conf; step(off, W("hold"), NOW);
    State lst = initial(&gen); play(lst, {"press", "turn+"});
    bool ok = true;
    for (State *o : {&conf, &off, &lst}) {
      State x = *o; Effect e = step(x, nc, NOW);
      Effect e2 = step(x, W("press"), NOW + READ_MS);
      ok = ok && !e.kind && x.noCase && !e2.kind && x.mode.kind == Mode::HOME;
    }
    State r = initial(&gen); for (const char **w = FENT; *w; w++) step(r, W(*w), NOW);
    step(r, nc, NOW + 1000);
    Effect u = step(r, W("hold"), NOW + 2000);
    report(c, ok && r.mode.kind == Mode::HOME && u.kind == Effect::UNDO && u.seq == 1, "ext: A10 no_case drops Confirm/Offset/list to a notice then Home; the Result keeps its undo", String(ok) + String(u.kind));
  }
  {  // B1 regression: a store from Offset carries the full body and line (press, turn x2, press, hold, turn, press = Fentanyl 2 min ago), the same as the Confirm store; Offset Save too
    State conf = initial(&gen); Effect ec; for (const char **w = FENT; *w; w++) { Effect x = step(conf, W(*w), NOW); if (x.kind == Effect::STORE) ec = x; }
    State o1 = initial(&gen); Effect eo; for (const char *w : {"press", "turn+", "turn+", "press", "hold", "turn+", "press"}) { Effect x = step(o1, W(w), NOW); if (x.kind == Effect::STORE) eo = x; }
    State o2 = initial(&gen); Effect es; for (const char *w : {"press", "turn+", "turn+", "press", "hold", "turn+", "button:save"}) { Effect x = step(o2, W(w), NOW); if (x.kind == Effect::STORE) es = x; }
    State o3 = initial(&gen); Effect et; for (const char *w : {"tap:8", "tap:1", "touchhold", "turn+", "press"}) { Effect x = step(o3, W(w), NOW); if (x.kind == Effect::STORE) et = x; }
    bool same = eo.kind == Effect::STORE && eo.t_offset_min == 2 && eo.line.length() > 0 && eo.line == ec.line && bodyEq(eo.body, ec.body) && es.kind == Effect::STORE && es.t_offset_min == 2 && es.line == ec.line && bodyEq(es.body, ec.body);
    bool ev = et.kind == Effect::STORE && et.t_offset_min == 2 && et.line.length() > 0 && et.body.length() > 2;
    bool shown = screen(o1).value.indexOf(eo.line) >= 0;
    report(c, same && ev && shown, "ext: B1 an Offset store carries the full body and line, equal to the Confirm store", eo.line + " off=" + eo.t_offset_min + " body=" + eo.body);
  }
  {  // decimal doses read clean (0.2, not 0.200000002980232)
    report(c, fmtNum(0.2f) == "0.2" && fmtNum(0.25) == "0.25" && fmtNum(100) == "100" && fmtNum(0.05f) == "0.05", "ext: fmtNum prints 0.2 for a float 0.2", fmtNum(0.2f));
  }
  {  // demo menu: its store effect is a demo store (the host never queues or sends it); a real case's store is not
    State d = initial(&gen); Effect ed; for (const char **w = FENT; *w; w++) { Effect x = step(d, W(*w), NOW); if (x.kind == Effect::STORE) ed = x; }
    Menu real = gen; real.caseId = "real-case"; real.demo = false;
    State r = initial(&real); Effect er; for (const char **w = FENT; *w; w++) { Effect x = step(r, W(*w), NOW); if (x.kind == Effect::STORE) er = x; }
    report(c, ed.kind == Effect::STORE && ed.caseId.startsWith("demo:") && demoStore(ed) && er.kind == Effect::STORE && !demoStore(er), "ext: demo-menu store is a demo store (never queued, never sent); a real case is not", ed.caseId + " / " + er.caseId);
  }
  Menu other = gen; other.caseId = "other"; other.caseLabel = "OT other, knee case"; other.demo = false;
  {  // a menu for another case during a Confirm: dropped, "Case changed" 3 s, Home on the same section; nothing stored for the old case; an Offset the same
    State conf = initial(&gen); toSection(conf, gen, "fluids"); play(conf, {"press", "press"});
    bool inConf = conf.mode.kind == Mode::CONFIRM;
    int sec = conf.sec;
    Input m; m.type = Input::MENU; m.menu = &other; Effect e = step(conf, m, NOW + 1000);
    bool notice = !e.kind && conf.mode.kind == Mode::NOTICE && screen(conf).title == "Case changed" && conf.menu == &other && conf.sec == sec;
    bool inert = true;
    for (const char *w : {"press", "hold", "touchhold", "tap:0", "tap:1", "button:save", "tick", "turn+"}) { State x = conf; if (step(x, W(w), NOW + 1500).kind != Effect::NONE) inert = false; }
    State t1 = conf; step(t1, W("tick"), NOW + 3999); State t2 = conf; step(t2, W("tick"), NOW + 4000);
    bool timed = t1.mode.kind == Mode::NOTICE && t2.mode.kind == Mode::HOME && t2.mode.i == sec;
    State lv = conf; step(lv, W("press"), NOW + 1000 + READ_MS);
    bool left = lv.mode.kind == Mode::HOME && lv.mode.i == sec;
    State nx = lv; Effect st = step(nx, W("press"), NOW); (void)st;
    Effect sv; for (const char *w : {"press", "press"}) sv = step(nx, W(w), NOW);
    bool newCase = sv.kind == Effect::STORE && sv.caseId == "other";
    State off = initial(&gen); play(off, {"press", "turn+", "turn+", "press"}); step(off, W("hold"), NOW);
    bool wasOff = off.mode.kind == Mode::OFFSET; step(off, m, NOW + 100);
    bool offN = wasOff && off.mode.kind == Mode::NOTICE;
    report(c, inConf && notice && inert && timed && left && newCase && offN, "ext: A10 other-case menu during Confirm/Offset: Case changed 3 s, Home on the same section, no old-case store", String(inConf) + String(notice) + String(inert) + String(timed) + String(left) + String(newCase) + String(offN));
  }
  {  // a case change during a Result and after it: the undo still reaches its own seq; Last shows the new case only; a store in the new case carries its id
    State r = initial(&gen); for (const char **w = FENT; *w; w++) step(r, W(*w), NOW);
    int64_t until = r.mode.until;
    Input m; m.type = Input::MENU; m.menu = &other; step(r, m, NOW + 1000);
    bool kept = r.mode.kind == Mode::RESULT && r.mode.until == until;
    State u = r; Effect e = step(u, W("hold"), NOW + 2000);
    bool undo = e.kind == Effect::UNDO && e.seq == 1 && e.caseId.length() == 0;
    Input ua; ua.type = Input::UNDO_ACK; ua.seq = 1; ua.ok = true; step(u, ua, NOW + 2100);
    bool ackd = u.menu == &other && u.done[0].undone;
    State later = r; step(later, W("press"), NOW + 20000); play(later, {"turn+", "press", "turn+", "press"});
    Screen ls = screen(later);
    bool empty = later.mode.kind == Mode::LAST && ls.items.size() == 1 && ls.items[0].text == "None yet";
    State st2 = r; step(st2, W("press"), NOW + 20000);
    Effect s2; for (const char *w : {"press", "press", "press"}) { Effect x = step(st2, W(w), NOW + 20000); if (x.kind == Effect::STORE) s2 = x; }
    report(c, kept && undo && ackd && empty && s2.kind == Effect::STORE && s2.caseId == "other", "ext: A10 case change during/after a Result: undo by seq, Last = new case, new store carries the new id", String(kept) + String(undo) + String(ackd) + String(empty) + String(s2.kind));
  }
  {  // a menu for another case on Home or in a list keeps the section; a same-case menu keeps an open Confirm
    State inList = initial(&gen); toSection(inList, gen, "position"); play(inList, {"press"});
    Input m; m.type = Input::MENU; m.menu = &other; step(inList, m, NOW);
    bool a = inList.menu == &other && inList.mode.kind == Mode::LIST;
    State conf = initial(&gen); play(conf, {"press", "turn+", "turn+", "press"});
    Input same; same.type = Input::MENU; same.menu = &gen; step(conf, same, NOW);
    report(c, a && conf.mode.kind == Mode::CONFIRM, "ext: A10 other-case menu in a list keeps the section; same-case menu keeps Confirm", String(a) + String(conf.mode.kind == Mode::CONFIRM));
  }
  // ---- knob-late (t4 demo/knob-late 7800c1d): every refused entry is held until the server stores it or a person removes it ----
  auto ACK = [](int seq, bool ok, const char *err = "") { Input i; i.type = Input::ACK; i.seq = seq; i.ok = ok; i.error = err; return i; };
  auto toLast = [&](State &st) { st.mode = Mode(); play(st, {"tap:1", "tap:2"}); };  // Case section, Last 5 entries
  auto held1 = [&](const char *err) { State r = initial(&gen); for (const char **w = FENT; *w; w++) step(r, W(*w), NOW); step(r, ACK(1, false, err), NOW + 100); return r; };
  {  // the refusal on the Result, the Case row, the row in Last, and ack ok afterwards
    State r = initial(&gen); for (const char **w = FENT; *w; w++) step(r, W(*w), NOW);
    String line = r.done[0].line;
    State okd = r; step(okd, ACK(1, true), NOW + 50);
    bool saved = okd.mode.kind == Mode::RESULT && screen(okd).title == "Saved" && screen(okd).ring == 1;
    step(r, ACK(1, false, "case_closed"), NOW + 100);
    Screen rs = screen(r);
    bool red = r.done[0].status == 3 && rs.title == "Not sent" && rs.ring == 3 && rs.value == String("15:30 ") + line + "\nKept in Case, Last 5 entries\nReason: case closed" && rs.buttons.empty();
    State late = r; step(late, ACK(1, true), NOW + 200); bool back = screen(late).title == "Saved" && screen(late).value == line + " at 15:30";
    State cs = r; cs.mode = Mode(); play(cs, {"tap:1"}); bool row = screen(cs).items[2].text == "Last 5 entries \xC2\xB7 1 not sent";
    Input m; m.type = Input::MENU; m.menu = &other; step(r, m, NOW + 200);
    toLast(r); Screen ls = screen(r);  // another case: a held entry is still listed
    bool listed = r.mode.kind == Mode::LAST && ls.items.size() == 1 && ls.items[0].text == String("15:30 ") + line && ls.items[0].held && ls.title == "Last entries \xC2\xB7 1 not sent" && ls.hint == "not sent \xC2\xB7 press: open";
    report(c, saved && red && back && row && listed, "ext: held: red Result, 'n not sent' row, listed for any case, ack ok = Saved", String(saved) + String(red) + String(back) + String(row) + String(listed));
  }
  {  // the held screen: a press or a turn goes back and never removes; the knob's hold removes
    State r = held1("record_signed"); toLast(r);
    Effect o = step(r, W("press"), NOW + 200); Screen h = screen(r);
    bool shown = r.mode.kind == Mode::HELD && !o.kind && h.title == "Not sent" && h.hint == "press: back \xC2\xB7 hold: remove" &&
                 h.value == String("15:30 ") + r.done[0].line + "\nReason: record signed\nCase: " + gen.caseLabel && h.buttons.size() == 2 && h.buttons[0].label == "Remove" && h.ring == 0;
    bool safe = true;
    for (const char *w : {"press", "turn+", "turn-", "swipe:right", "button:keep"}) { State x = r; Effect e = step(x, W(w), NOW + 300); safe = safe && !e.kind && x.mode.kind == Mode::LAST && x.mode.i == 0 && !x.done[0].undone; }
    for (const char *w : {"touchhold", "tap:0", "swipe:left", "swipe:up", "swipe:down", "button:save", "button:cancel", "button:back", "tick"}) { State x = r; Effect e = step(x, W(w), NOW + 300); safe = safe && !e.kind && x.mode.kind == Mode::HELD && !x.done[0].undone; }
    Effect e = step(r, W("hold"), NOW + 400);
    bool removed = e.kind == Effect::UNDO && e.seq == 1 && r.mode.kind == Mode::LAST && r.done[0].undone && screen(r).items[0].text == "None yet";
    report(c, shown && safe && removed, "ext: held screen: press/turn go back, never remove; hold removes", String(shown) + String(safe) + String(removed));
  }
  {  // by touch: Remove twice within 3 s; tick ends the arm; no_case and a new menu leave the screen open
    State r = held1("no"); toLast(r); step(r, W("tap:0"), NOW + 200);
    Effect a = step(r, W("button:undo"), NOW + 300);
    bool armed = r.mode.kind == Mode::HELD && !a.kind && screen(r).buttons[0].label == "Remove, sure?";
    State t = r; step(t, W("tick"), NOW + 300 + ARM_MS);
    bool ended = t.mode.kind == Mode::HELD && screen(t).buttons[0].label == "Remove";
    State slow = r; Effect b = step(slow, W("button:undo"), NOW + 300 + ARM_MS);
    bool again = !b.kind && slow.mode.kind == Mode::HELD;
    Input nc; nc.type = Input::NO_CASE; Input m; m.type = Input::MENU; m.menu = &other;
    State k = r; step(k, nc, NOW + 400); bool open = k.mode.kind == Mode::HELD && screen(k).header == "";
    step(k, m, NOW + 500); open = open && k.mode.kind == Mode::HELD;
    State n = held1("no"); step(n, nc, NOW + 200); toLast(n); step(n, W("press"), NOW + 300); open = open && n.mode.kind == Mode::HELD;  // opens with no active case too
    Effect e = step(r, W("button:undo"), NOW + 1000);
    bool removed = e.kind == Effect::UNDO && e.seq == 1 && r.mode.kind == Mode::LAST;
    report(c, armed && ended && again && open && removed, "ext: held screen by touch: Remove twice within 3 s; open with no_case and a new menu", String(armed) + String(ended) + String(again) + String(open) + String(removed));
  }
  {  // accepted while its held screen is open: the Saved Result of that entry, with its Undo
    State r = held1("no"); toLast(r); step(r, W("press"), NOW + 200);
    State o = r; step(o, ACK(1, false, "other words"), NOW + 250);
    bool stays = o.mode.kind == Mode::HELD && screen(o).value.indexOf("\nReason: other words\n") >= 0;
    step(r, ACK(1, true), NOW + 300);
    bool res = r.mode.kind == Mode::RESULT && screen(r).title == "Saved" && screen(r).value == r.done[0].line + " at 15:30" && r.mode.until == NOW + 300 + RESULT_MS && !r.mode.arm;
    Effect u = step(r, W("hold"), NOW + 400);
    report(c, stays && res && u.kind == Effect::UNDO && u.seq == 1, "ext: held, then ok: Saved Result with Undo; refused again: the new reason", String(stays) + String(res));
  }
  {  // Last: every held entry first (no limit), then at most 5 standing entries of the case on screen
    State st = initial(&gen);
    for (int k = 1; k <= 13; k++) { st.mode = Mode(); for (const char **w = FENT; *w; w++) step(st, W(*w), NOW + k * 60000); if (k <= 6) step(st, ACK(k, false, "no"), NOW + k * 60000 + 1); }
    toLast(st);
    std::vector<Item> all; itemsOf(st, all);
    bool n = all.size() == 11, order = n;
    for (int k = 0; order && k < 6; k++) order = all[k].held;
    for (int k = 6; order && k < 11; k++) order = !all[k].held;
    order = order && all[0].text.indexOf("15:36") >= 0 && all[6].text.startsWith("15:43");
    State sel = st; sel.mode.i = 6; Screen ss = screen(sel);  // a standing row selected: its own hint, the held rows above it still marked
    order = order && ss.title == "Last entries \xC2\xB7 6 not sent" && ss.hint == "waiting \xC2\xB7 press: choose" && ss.items[0].held && !ss.items[2].held;
    report(c, n && order, "ext: Last: all held rows first, then 5 of the case", String((int)all.size()));
  }
  {  // a refused cancel: no screen changes; Home tells it once and keeps its cursor; the row says it once more, and the host hears `seen`
    State r = initial(&gen); for (const char **w = FENT; *w; w++) step(r, W(*w), NOW); step(r, ACK(1, true), NOW + 50); step(r, W("hold"), NOW + 100);
    Input no; no.type = Input::UNDO_ACK; no.seq = 1; no.ok = false; no.error = "a\r\n\tb";
    Mode::Kind was = r.mode.kind; step(r, no, NOW + 200);
    bool quiet = r.mode.kind == was && !r.done[0].undone && r.done[0].hasStands && r.done[0].stands == "a b";
    r.mode = Mode(); r.mode.i = 4; step(r, W("tick"), NOW + 2000); Screen n = screen(r);
    bool told = r.mode.kind == Mode::NOTICE && n.title == "Not undone" && n.ring == 3 && n.value == String("15:30 ") + r.done[0].line + "\nReason: a b\nCase: " + gen.caseLabel;
    step(r, W("press"), NOW + 3100); bool back = r.mode.kind == Mode::HOME && r.mode.i == 4;
    step(r, W("tick"), NOW + 5000); bool once = r.mode.kind == Mode::HOME;
    toLast(r); bool title = screen(r).title == "Last entries \xC2\xB7 1 not undone" && screen(r).hint == "not undone \xC2\xB7 press: open";
    Effect e = step(r, W("press"), NOW + 6000);
    bool seen = e.kind == Effect::SEEN && e.seq == 1 && r.mode.kind == Mode::NOTICE && !r.done[0].hasStands;
    step(r, W("press"), NOW + 7100); bool sec = r.mode.kind == Mode::HOME && r.mode.i == r.sec;
    report(c, quiet && told && back && once && title && seen && sec, "ext: refused cancel: told once on Home, seen on opening", String(quiet) + String(told) + String(back) + String(once) + String(title) + String(seen) + String(sec));
  }
  {  // version 6 (a, b, c): a message takes no input for 1 s, Home's and a refused Result stand until a hand, and Home waits for a quiet knob
    State r = held1("no"); r.done[0].told = false; r.mode = Mode(); r.hasHand = true; r.hand = NOW + 1000;
    step(r, W("tick"), NOW + 1000 + QUIET_MS - 1); bool waits = r.mode.kind == Mode::HOME;
    const int64_t up = NOW + 1000 + QUIET_MS; step(r, W("tick"), up); bool told = r.mode.kind == Mode::NOTICE;
    State a = r; step(a, W("press"), up + READ_MS - 1); bool early = a.mode.kind == Mode::NOTICE; step(a, W("press"), up + READ_MS); early = early && a.mode.kind == Mode::HOME;
    State h = r; step(h, W("hold"), up + READ_MS + HOLD_BEGAN_MS - 1); bool began = h.mode.kind == Mode::NOTICE; step(h, W("hold"), up + READ_MS + HOLD_BEGAN_MS); began = began && h.mode.kind == Mode::HOME;
    State b = r; step(b, W("press"), up - 5000); bool back = b.mode.kind == Mode::HOME;  // the clock was put back: nothing is ignored
    step(r, W("tick"), up + 3600000); bool calm = r.mode.kind == Mode::NOTICE && screen(r).ring == 0 && screen(r).title == "Not sent";
    State q = initial(&gen); for (const char **w = FENT; *w; w++) step(q, W(*w), NOW); step(q, ACK(1, false, "no"), NOW + 100);
    step(q, W("press"), NOW + 500); bool res = q.mode.kind == Mode::RESULT && screen(q).ring == 3;
    step(q, W("tick"), NOW + 100000); res = res && q.mode.kind == Mode::RESULT && screen(q).ring == 0 && screen(q).title == "Not sent";
    step(q, W("press"), NOW + 100001); res = res && q.mode.kind == Mode::HOME;
    report(c, waits && told && early && began && back && calm && res, "ext: v6 a message cannot be missed: 1 s, a hold from its beginning, stands until a hand, Home waits", String(waits) + told + early + began + back + calm + res);
  }
  {  // version 6 (d): a list left for a minute tells; Cancel stays
    State r = held1("no"); r.done[0].told = false; r.mode = Mode(); play(r, {"tap:1"}, NOW + 200); bool list = r.mode.kind == Mode::LIST;
    step(r, W("tick"), NOW + 200 + IDLE_MS - 1); list = list && r.mode.kind == Mode::LIST;
    step(r, W("tick"), NOW + 200 + IDLE_MS); bool home = r.mode.kind == Mode::HOME && r.mode.i == r.sec;
    step(r, W("tick"), NOW + 300 + IDLE_MS); bool told = r.mode.kind == Mode::NOTICE;
    State k = held1("no"); k.done[0].told = false; k.mode = Mode(); k.mode.kind = Mode::CANCEL; k.mode.seq = 1; k.hasHand = true; k.hand = NOW; step(k, W("tick"), NOW + 10 * IDLE_MS);
    report(c, list && home && told && k.mode.kind == Mode::CANCEL, "ext: v6 a knob left on a list tells; Cancel stays", String(list) + home + told);
  }
  {  // version 6 (e, f): another patient's case is named; Home's message goes out of date and tells what is left
    State r = initial(&gen); for (int k = 0; k < 2; k++) { r.mode = Mode(); for (const char **w = FENT; *w; w++) step(r, W(*w), NOW); }
    step(r, ACK(1, false, "no"), NOW + 100); step(r, ACK(2, false, "no"), NOW + 200); r.mode = Mode(); for (Done &d : r.done) d.told = false;
    step(r, W("tick"), NOW + 5000); bool two = r.mode.kind == Mode::NOTICE && screen(r).title == "2 entries to check";
    step(r, ACK(2, true), NOW + 5100); bool stale = r.mode.kind == Mode::HOME && !r.done[1].told;
    step(r, W("tick"), NOW + 5200); bool one = screen(r).title == "Not sent" && screen(r).value.indexOf("\nKept in Case, Last 5 entries\n") >= 0;
    Input m; m.type = Input::MENU; m.menu = &other; step(r, m, NOW + 5300); bool gone = r.mode.kind == Mode::HOME;
    step(r, W("tick"), NOW + 5400); bool named = screen(r).value.indexOf(String("\nCase: ") + gen.caseLabel + "\n") >= 0;
    report(c, two && stale && one && gone && named, "ext: v6 the message names another patient's case, and is told again when out of date", String(two) + stale + one + gone + named);
  }
  {  // version 6 (g, h): a hold on a refused Result opens the held screen; stored after all gives 10 s again; a repeated refusal changes nothing
    State r = held1("no"); State g = r; Effect e = step(g, W("hold"), NOW + 100 + READ_MS + HOLD_BEGAN_MS);
    bool opened = !e.kind && g.mode.kind == Mode::HELD && g.mode.seq == 1 && !g.done[0].undone;
    State again = r; step(again, ACK(1, false, "other"), NOW + 3000); bool same = again.mode.until == r.mode.until && screen(again).value.indexOf("\nReason: other") >= 0;
    step(r, W("tick"), NOW + 60000); step(r, ACK(1, true), NOW + 70000);
    bool saved = r.mode.kind == Mode::RESULT && r.mode.result == 0 && !r.mode.calm && r.mode.until == NOW + 70000 + RESULT_MS && screen(r).ring == 1;
    report(c, opened && same && saved, "ext: v6 hold on a refused Result, refused then stored, refused twice", String(opened) + same + saved);
  }
  {  // only the newest 60 plainly saved rows stay
    State st = initial(&gen);
    for (int k = 1; k <= 70; k++) { st.mode = Mode(); for (const char **w = FENT; *w; w++) step(st, W(*w), NOW + k * 60000); if (k != 2) step(st, ACK(k, true), NOW + k * 60000 + 1); }
    bool cut = st.done.size() == 62 && st.done.back().seq == 2 && st.done[60].seq == 10;
    report(c, cut, "ext: done keeps the newest 60 saved rows and every other row", String((int)st.done.size()));
  }
  {  // amendment (3): an open Confirm keeps its node; if the item vanished: press/hold/swipe right go Back, turn/touchHold/Save do nothing
    Menu bare = gen; bare.home.clear();
    auto gone = [&]() { State st = initial(&gen);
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
    State st = initial(&gen);
    Effect e1 = step(st, W("swipe:up"), NOW); bool a = st.mode.i == 8;
    Effect e2 = step(st, W("swipe:down"), NOW); Effect e3 = step(st, W("swipe:down"), NOW); bool b = st.mode.i == 1;
    State l = initial(&gen); play(l, {"press", "swipe:up"}); bool pg = st.mode.kind == Mode::HOME && l.mode.kind == Mode::LIST && l.mode.i == 6;
    report(c, a && b && pg && !e1.kind && !e2.kind && !e3.kind, "ext: A9 F3 Home swipe up/down moves one section; lists page by 5", String(a) + String(b) + String(pg));
  }
  {  // A9 F4: a press on a list entry opens its Confirm and stores nothing; a second press stores
    State st = initial(&gen);
    step(st, W("tap:8"), NOW);
    Effect e1 = step(st, W("press"), NOW); bool conf = st.mode.kind == Mode::CONFIRM && e1.kind == Effect::NONE && st.seq == 0;
    Effect e2 = step(st, W("press"), NOW);
    report(c, conf && e2.kind == Effect::STORE && st.mode.kind == Mode::RESULT, "ext: A9 F4 press on a list entry opens Confirm, second press stores", effStr(e2));
  }
  {  // A9 B1: a menu refresh updates the screen an Offset returns to; an Offset over a gone Confirm or a gone list row never stores and never crashes
    Menu bare = gen; bare.home.clear();
    Input mb; mb.type = Input::MENU; mb.menu = &bare;
    State a = initial(&gen); play(a, {"tap:8", "tap:1", "hold"});  // Offset over Confirm
    bool off1 = a.mode.kind == Mode::OFFSET; step(a, mb, NOW + 10);
    Effect ea = step(a, W("press"), NOW + 20); bool a1 = !ea.kind && a.mode.kind == Mode::CONFIRM && a.mode.gone && a.seq == 0;
    State b = initial(&gen); play(b, {"tap:8", "tap:1", "hold"}); step(b, mb, NOW + 10);
    Effect eb = step(b, W("button:save"), NOW + 20); bool b1 = !eb.kind && b.mode.kind == Mode::CONFIRM && b.mode.gone;
    State d = initial(&gen); play(d, {"tap:8", "hold"});  // Offset opened from the Events list row (src set)
    bool off2 = d.mode.kind == Mode::OFFSET && d.mode.hasSrc; step(d, mb, NOW + 10);
    Effect ed = step(d, W("press"), NOW + 20); bool d1 = !ed.kind && d.mode.kind == Mode::HOME && d.seq == 0;
    report(c, off1 && a1 && b1 && off2 && d1, "ext: A9 B1 Offset follows menu refresh; over a gone Confirm or list it never stores", String(off1) + String(a1) + String(b1) + String(off2) + String(d1));
  }
  {  // A9b: an Offset opened from a list row whose entry vanishes cannot store; the row kept still stores
    Menu noRow = gen; noRow.home[8].children.erase(noRow.home[8].children.begin());  // Induction gone, Events list stays
    Input mr; mr.type = Input::MENU; mr.menu = &noRow;
    State a = initial(&gen); play(a, {"tap:8", "hold"}); step(a, mr, NOW + 10);
    Effect ea = step(a, W("press"), NOW + 20); bool a1 = !ea.kind && a.mode.kind == Mode::LIST && a.mode.path.size() == 1 && a.seq == 0;
    State b = initial(&gen); play(b, {"tap:8", "hold"}); step(b, mr, NOW + 10);
    Effect eb = step(b, W("button:save"), NOW + 20); bool b1 = !eb.kind && b.mode.kind == Mode::LIST && b.seq == 0;
    Input same; same.type = Input::MENU; same.menu = &gen;
    State k = initial(&gen); play(k, {"tap:8", "hold"}); step(k, same, NOW + 10);
    Effect ek = step(k, W("press"), NOW + 20); bool k1 = ek.kind == Effect::STORE && k.mode.kind == Mode::RESULT;
    Menu noEv = gen; noEv.home[8].children.clear();  // the whole Events list is empty
    Input me; me.type = Input::MENU; me.menu = &noEv;
    State z = initial(&gen); play(z, {"tap:8", "hold"}); step(z, me, NOW + 10);
    Effect ez = step(z, W("press"), NOW + 20); bool z1 = !ez.kind && z.seq == 0 && z.mode.kind != Mode::OFFSET && z.mode.kind != Mode::RESULT;
    report(c, a1 && b1 && k1 && z1, "ext: A9b Offset from a vanished list row cannot store; a kept row stores", String(a1) + String(b1) + String(k1) + String(z1));
  }
  {  // A9 F1: back from a vanished Confirm goes to the nearest list level that still exists, never an empty list
    Menu noMore = gen; { auto &ch = noMore.home[8].children; ch.pop_back(); }  // More (last child of Events) gone
    Input mm; mm.type = Input::MENU; mm.menu = &noMore;
    State st = initial(&gen);
    play(st, {"tap:8", "tap:6", "tap:1"});  // Events, More, first More entry -> Confirm
    bool conf = st.mode.kind == Mode::CONFIRM && st.mode.path.size() == 2;
    step(st, mm, NOW + 10); bool gone = st.mode.gone;
    Effect e = step(st, W("press"), NOW + 20);
    bool back = !e.kind && st.mode.kind == Mode::LIST && st.mode.path.size() == 1 && st.mode.path[0] == "events" && st.mode.i == 1;
    report(c, conf && gone && back, "ext: A9 F1 vanished Confirm goes to the nearest list level that exists", String(conf) + String(gone) + String(back));
  }
  {  // amendment (4): leaving Confirm is labelled Back; Cancel entry only voids
    State st = initial(&gen);
    play(st, {"tap:8", "tap:1"});
    Screen s = screen(st);
    bool back = s.buttons.size() == 2 && s.buttons[1].id == "back" && s.buttons[1].label == "Back";
    report(c, back, "ext: Confirm leave button reads Back", s.buttons.size() > 1 ? s.buttons[1].label : String("-"));
  }
}

// swipe-only fuzz: from many reachable modes, random swipes must never emit store/undo nor change seq/done
static const char *PREFIX[][8] = {
  {nullptr}, {"tap:8", nullptr}, {"tap:0", nullptr}, {"tap:0", "tap:3", nullptr}, {"tap:8", "tap:1", nullptr},
  {"tap:8", "hold", nullptr}, {"tap:0", "tap:3", "button:save", nullptr}, {"tap:7", nullptr},
  {"tap:0", "tap:3", "button:save", "tap:-1", "tap:1", "tap:2", nullptr},          // Last
  {"tap:0", "tap:3", "button:save", "tap:-1", "tap:1", "tap:2", "tap:0", nullptr},  // CancelConfirm
  {"tap:1", "tap:2", nullptr}, {"tap:1", "tap:2", "tap:1", nullptr}, {"tap:0", "tap:3", "button:save", "button:undo", nullptr},
};
static void fuzz(const Menu &gen, const Menu &reg, int n, Counts &c) {
  const char *dirs[] = {"swipe:left", "swipe:right", "swipe:up", "swipe:down"};
  int swipes = 0, bad = 0, npre = sizeof(PREFIX) / sizeof(PREFIX[0]);
  for (int q = 0; q < n; q++) {
    const Menu &menu = (esp_random() & 1) ? reg : gen;
    State st = initial(&menu);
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
    if (st.seq != seq0 || st.done.size() != done0 || undone1 != undone0 ) viol = true;
    if (viol) bad++;
  }
  Serial.printf("  fuzz: %d sequences, %d swipes, %d violations\n", n, swipes, bad);
  report(c, bad == 0, "swipe-only fuzz (no store/undo/cancel)", String(n) + " sequences");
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
