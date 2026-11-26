// C++ port of src/lib/knob/nav.ts (t4 demo/knob-tree @ 9643a66, nine-section Home), rule for rule. Pure logic, no I/O.
// Function and rule order follow the TypeScript file so the two can be diffed by eye. ref/nav.ts is the reference.
// Differences forced by C++: the state is mutated in place (TS builds new objects); times are int64 ms; the menu is a pointer owned by the host.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <memory>
#include <vector>
#include "menu.h"

namespace nav {

static const int64_t RESULT_MS = 10000, ARM_MS = 3000;
static const int PAGE = 5, WINDOW = 5;

struct CaseItem { String id, label; };
struct Pending { String label, line, body; };
struct Done { int seq = 0; String caseId, line, clock; int status = 0; /*0 queued 1 saved 2 refused*/ bool undone = false; String error; };

struct Mode {
  enum Kind { HOME, LIST, CONFIRM, OFFSET, RESULT, LAST, CANCEL, CASE, LOADING } kind = HOME;
  int i = 0;                       // home, list, offset, last, case
  std::vector<String> path;        // list, confirm
  String id;                       // confirm
  int option = 0, offsetMin = 0;   // confirm
  Pending pending;                 // offset
  std::shared_ptr<Mode> back;      // offset
  bool hasSrc = false; std::vector<String> srcPath; String srcId;  // offset opened from a list row: the list path and row id, checked against the menu before anything is stored
  int result = 1;                  // result: 0 saved 1 queued 2 refused
  String line, clock;              // result
  int entrySeq = 0;                // result
  int64_t until = 0;               // result: until_ms
  bool undoRefusal = false;        // result: the refusal of an undo
  int64_t arm = 0;                 // result: Undo armed until this time (0 = not armed)
  int confirm = -1;                // case: the row asked to switch (-1 = null)
  int seq = 0;                     // cancel
  String caseId;                   // loading
  int req = 0;                     // loading: request id of the switch
  std::shared_ptr<Node> held;      // confirm: the node, kept even if the menu refreshes
  bool gone = false;               // confirm: the item is no longer in the menu (nothing can be saved)
};

struct State {
  const Menu *menu = nullptr;
  std::vector<CaseItem> cases;
  int tzMin = 330;
  int seq = 0;
  int reqCounter = 0;              // last switch request id issued
  std::vector<Done> done;          // newest first
  Mode mode;
  int sec = 0;                     // the Home section last entered; Home returns to it after a store, an undo, a Result timeout, or leaving Last or Case
};

struct Input {
  enum Type { TURN, PRESS, HOLD, TAP, SWIPE, BUTTON, TICK, ACK, UNDO_ACK, MENU, CASES, TOUCH_HOLD } type = TICK;
  int dir = 0;                     // turn +1/-1
  int index = 0;                   // tap
  String s;                        // swipe: left|right|up|down ; button id
  int seq = 0; bool ok = false; String error;       // ack, undo_ack
  const Menu *menu = nullptr;      // menu
  int req = 0;                     // menu: request id of the reply (0 = a refresh of the open case)
  std::vector<CaseItem> cases;     // cases
};

struct Effect {
  enum Kind { NONE, STORE, UNDO, SWITCH_CASE } kind = NONE;
  int req = 0;                     // switch_case: request id
  String caseId, body, line;       // store (caseId also switch_case)
  int t_offset_min = 0, seq = 0;   // store; undo uses seq
};

static State initial(const Menu *menu, const std::vector<CaseItem> &cases = {}, int tzMin = 330, int seq = 0) {
  State s; s.menu = menu; s.cases = cases; s.tzMin = tzMin; s.seq = seq; s.mode.kind = Mode::HOME; s.mode.i = 0; return s;
}

// ---- helpers ------------------------------------------------------------------------------------------------------------
static const std::vector<Node> EMPTY_NODES;
/** True when every id of the path still names a list or section of the menu. */
static bool pathExists(const Menu &menu, const std::vector<String> &path) {
  const std::vector<Node> *nodes = &menu.home;
  for (const String &id : path) {
    const Node *next = nullptr;
    for (const Node &n : *nodes) if ((n.kind == Node::LIST || n.kind == Node::SECTION) && n.id == id) { next = &n; break; }
    if (!next) return false;
    nodes = &next->children;
  }
  return true;
}
static const std::vector<Node> &listAt(const Menu &menu, const std::vector<String> &path) {
  const std::vector<Node> *nodes = &menu.home;
  for (const String &id : path) {
    const Node *next = nullptr;
    for (const Node &n : *nodes) if ((n.kind == Node::LIST || n.kind == Node::SECTION) && n.id == id) { next = &n; break; }
    if (!next) return EMPTY_NODES;
    nodes = &next->children;
  }
  return *nodes;
}
static String nodeText(const Node &n) {
  if (n.kind == Node::LAST) return "Last 5 entries";
  if (n.kind == Node::CASE) return "Switch case";
  if (n.kind == Node::LIST) return n.label + " \xE2\x80\xBA";  // ›
  return n.label;
}
static String keyOf(const Node &n) { return n.kind == Node::LAST ? String("last") : n.kind == Node::CASE ? String("case") : n.id; }

struct Item { String text; const Node *node = nullptr; bool back = false; };

static std::vector<const Done *> standing(const State &s) {
  std::vector<const Done *> r;
  for (const Done &d : s.done) {
    if (d.caseId == s.menu->caseId && !d.undone && d.status != 2) r.push_back(&d);
    if (r.size() >= 5) break;
  }
  return r;
}
static int wrap(int i, int n) { return n <= 0 ? 0 : ((i % n) + n) % n; }
static String pad2(int n) { char b[8]; snprintf(b, sizeof b, "%02d", n); return String(b); }
static String clockOf(int64_t ms, int tzMin) {
  int64_t t = ms + (int64_t)tzMin * 60000;
  int64_t m = (t / 60000) % 1440; if (m < 0) m += 1440;
  return pad2((int)(m / 60)) + ":" + pad2((int)(m % 60));
}
static String fmtNum(double v) {
  char b[40];
  if (v == floor(v) && fabs(v) < 1e15) snprintf(b, sizeof b, "%lld", (long long)v); else snprintf(b, sizeof b, "%.15g", v);
  return String(b);
}
static String fillTpl(const String &t, double v) { String s = t; s.replace("{v}", fmtNum(v)); return s; }
static String bodyWith(const Node &node, double value) {
  JsonDocument d;
  if (deserializeJson(d, node.body)) return node.body;
  JsonVariant tgt = d["entries"].is<JsonArray>() ? d["entries"][0].as<JsonVariant>() : d["entry"].as<JsonVariant>();
  if (value == floor(value) && fabs(value) < 1e15) tgt[node.field] = (long long)value; else tgt[node.field] = value;
  String out; serializeJson(d, out); return out;
}
static const Node *confirmNode(const Menu &menu, const std::vector<String> &path, const String &id) {
  for (const Node &n : listAt(menu, path)) if ((n.kind == Node::ADJUST || n.kind == Node::ENTRY) && n.id == id) return &n;
  return nullptr;
}
static Pending pendingOf(const Node &n, int option) {
  Pending p;
  if (n.kind == Node::ENTRY) { p.label = n.label; p.line = n.line; p.body = n.body; }
  else { p.label = n.label; p.line = fillTpl(n.line_template, n.options[option]); p.body = bodyWith(n, n.options[option]); }
  return p;
}
static bool isTotal(const Node &n) { return n.field == "volume_ml"; }

/** The items of the screen the state shows (Home and lists, Offset, Last, Case); false for the other screens. */
static bool itemsOf(const State &s, std::vector<Item> &out) {
  out.clear();
  const Mode &m = s.mode;
  if (m.kind == Mode::HOME) { for (const Node &n : s.menu->home) out.push_back({nodeText(n), &n, false}); return true; }
  if (m.kind == Mode::LIST) {
    out.push_back({String("\xE2\x80\xB9 Back"), nullptr, true});  // ‹ Back
    for (const Node &n : listAt(*s.menu, m.path)) out.push_back({nodeText(n), &n, false});
    return true;
  }
  if (m.kind == Mode::OFFSET) { for (int n : s.menu->offsets) out.push_back({n == 0 ? String("Now") : String(n) + " min ago", nullptr, false}); return true; }
  if (m.kind == Mode::LAST) { for (const Done *d : standing(s)) out.push_back({d->clock + " " + d->line, nullptr, false}); return true; }
  if (m.kind == Mode::CASE) {
    for (size_t j = 0; j < s.cases.size(); j++) out.push_back({m.confirm == (int)j ? String("Switch to ") + s.cases[j].label + "?" : s.cases[j].label, nullptr, false});
    return true;
  }
  return false;
}

// ---- the step -------------------------------------------------------------------------------------------------------------------
static Effect NOEFF;
static const Node *heldNode(const State &s, const Mode &m) { return m.held ? m.held.get() : confirmNode(*s.menu, m.path, m.id); }
static Effect effStore(State &s, const Pending &p, int offsetMin, int64_t now) {
  int seq = s.seq + 1;
  String clock = clockOf(now - (int64_t)offsetMin * 60000, s.tzMin);
  Done d; d.seq = seq; d.caseId = s.menu->caseId; d.line = p.line; d.clock = clock; d.status = 0; d.undone = false;
  s.seq = seq;
  s.done.insert(s.done.begin(), d);
  Mode m; m.kind = Mode::RESULT; m.result = 1; m.line = p.line; m.clock = clock; m.entrySeq = seq; m.until = now + RESULT_MS;
  s.mode = m;
  Effect e; e.kind = Effect::STORE; e.caseId = s.menu->caseId; e.body = p.body; e.t_offset_min = offsetMin; e.seq = seq; e.line = p.line;
  return e;
}
/** Home with the cursor on the section last used (or on `i`), clamped to the menu. */
static Effect goHome(State &s, int i = -1) {
  int n = (int)s.menu->home.size();
  if (i < 0) i = s.sec;
  Mode m; m.kind = Mode::HOME; m.i = max(0, min(i, n - 1)); s.mode = m; return NOEFF;
}
static Effect toMode(State &s, const Mode &m) { s.mode = m; return NOEFF; }

static int indexOfList(const std::vector<Node> &v, const String &id) {
  for (size_t k = 0; k < v.size(); k++) if ((v[k].kind == Node::LIST || v[k].kind == Node::SECTION) && v[k].id == id) return (int)k;
  return -1;
}
static int indexOfNodeId(const std::vector<Node> &v, const String &id) {
  for (size_t k = 0; k < v.size(); k++) if (v[k].id == id && v[k].kind != Node::LAST && v[k].kind != Node::CASE) return (int)k;
  return -1;
}
static Effect backFrom(State &s, const std::vector<String> &path) {
  if (path.empty()) return goHome(s);
  std::vector<String> parent(path.begin(), path.end() - 1);
  int at = indexOfList(listAt(*s.menu, parent), path.back());
  if (!parent.empty()) { Mode m; m.kind = Mode::LIST; m.path = parent; m.i = at + 1; return toMode(s, m); }
  return goHome(s, at > 0 ? at : 0);
}
static Effect backFromConfirm(State &s, const Mode &m) {
  if (m.path.size() == 1) {  // a total opened straight from Home goes straight back to Home
    for (size_t k = 0; k < s.menu->home.size(); k++) if (s.menu->home[k].id == m.path[0] && s.menu->home[k].direct) return goHome(s, (int)k);
  }
  if (m.path.empty()) { int at = indexOfNodeId(listAt(*s.menu, m.path), m.id); return goHome(s, at > 0 ? at : 0); }
  // The list it came from may be gone too: go to the nearest level that still exists, else Home on the section.
  for (int k = (int)m.path.size(); k >= 1; k--) {
    std::vector<String> prefix(m.path.begin(), m.path.begin() + k);
    if (!pathExists(*s.menu, prefix)) continue;
    const std::vector<Node> &nodes = listAt(*s.menu, prefix);
    int at = k == (int)m.path.size() ? indexOfNodeId(nodes, m.id) : -1;
    Mode n; n.kind = Mode::LIST; n.path = prefix; n.i = at >= 0 ? at + 1 : nodes.empty() ? 0 : 1; return toMode(s, n);
  }
  return goHome(s);
}

/** `touch`: the item was tapped. An entry then opens Confirm; the knob's press stores it at once. */
static Effect pressItem(State &s, const Item &item, const std::vector<String> *path, int64_t now, bool touch) {
  static const std::vector<String> none;
  const std::vector<String> &p = path ? *path : none;
  if (item.back) return backFrom(s, p);
  const Node *node = item.node;
  if (!node) return NOEFF;
  Mode m;
  if (node->kind == Node::SECTION) {
    s.sec = s.mode.i;
    const Node *only = (node->direct && !node->children.empty()) ? &node->children[0] : nullptr;
    if (only && only->kind == Node::ADJUST) { m.kind = Mode::CONFIRM; m.path = {node->id}; m.id = only->id; m.option = only->index; m.offsetMin = 0; m.held = std::make_shared<Node>(*only); return toMode(s, m); }
    m.kind = Mode::LIST; m.path = {node->id}; m.i = node->children.empty() ? 0 : 1; return toMode(s, m);
  }
  if (node->kind == Node::LIST) { m.kind = Mode::LIST; m.path = p; m.path.push_back(node->id); m.i = node->children.empty() ? 0 : 1; return toMode(s, m); }
  if (node->kind == Node::ENTRY) {
    (void)touch; (void)now;  // a press or a tap on an entry always opens its Confirm; nothing stores from a list
    m.kind = Mode::CONFIRM; m.path = p; m.id = node->id; m.option = 0; m.offsetMin = 0; m.held = std::make_shared<Node>(*node); return toMode(s, m);
  }
  if (node->kind == Node::ADJUST) { m.kind = Mode::CONFIRM; m.path = p; m.id = node->id; m.option = node->index; m.offsetMin = 0; m.held = std::make_shared<Node>(*node); return toMode(s, m); }
  if (node->kind == Node::LAST) { m.kind = Mode::LAST; m.i = 0; return toMode(s, m); }
  m.kind = Mode::CASE; m.i = 0; m.confirm = -1; return toMode(s, m);
}

static Effect ack(State &s, const Input &in) {
  int status = in.ok ? 1 : 2;
  for (Done &d : s.done) if (d.seq == in.seq) { d.status = status; d.error = in.error; }
  Mode &m = s.mode;
  if (m.kind == Mode::RESULT && m.entrySeq == in.seq) { m.result = status; if (!in.ok && in.error.length()) m.line = in.error; }
  return NOEFF;
}
static Effect undoAck(State &s, const Input &in, int64_t now) {
  if (in.ok) return NOEFF;
  for (Done &d : s.done) if (d.seq == in.seq) d.undone = false;
  Mode m; m.kind = Mode::RESULT; m.result = 2; m.line = in.error.length() ? in.error : String("The entry was not undone."); m.clock = ""; m.entrySeq = in.seq; m.until = now + RESULT_MS; m.undoRefusal = true;
  return toMode(s, m);
}

/** The mode after a menu refresh: Home and lists keep the cursor on the same item id; an open Confirm keeps its node and is marked gone when the item
 *  is no longer in the menu (nothing can be saved); a list that is gone falls back to Home on the section used. */
static Mode refreshedMode(const Menu *old, const Menu *menu, const Mode &mode, int sec) {
  Mode m = mode;
  if (m.kind == Mode::HOME) {
    int at = -1;
    if (m.i >= 0 && m.i < (int)old->home.size()) {
      String key = keyOf(old->home[m.i]);
      for (size_t k = 0; k < menu->home.size(); k++) if (keyOf(menu->home[k]) == key) { at = (int)k; break; }
    }
    int lim = (int)menu->home.size() - 1;
    m.i = at >= 0 ? at : max(0, min(m.i, lim));
    return m;
  }
  if (m.kind == Mode::LIST) {
    const std::vector<Node> &before = listAt(*old, m.path), &after = listAt(*menu, m.path);
    if (after.empty() && !before.empty()) { Mode h; h.kind = Mode::HOME; h.i = max(0, min(sec, (int)menu->home.size() - 1)); return h; }
    int at = -1;
    if (m.i > 0 && m.i - 1 < (int)before.size()) {
      String key = keyOf(before[m.i - 1]);
      for (size_t k = 0; k < after.size(); k++) if (keyOf(after[k]) == key) { at = (int)k; break; }
    }
    m.i = m.i == 0 ? 0 : at >= 0 ? at + 1 : max(0, min(m.i, (int)after.size()));
    return m;
  }
  if (m.kind == Mode::CONFIRM) { if (!confirmNode(*menu, m.path, m.id)) m.gone = true; return m; }  // keeps its own node (m.held)
  return m;
}

/** A new menu (firmware rule 1): replaces the menu, keeps the mode and the cursor's item. An Offset is a layer over the screen it came from: that screen is refreshed the same way. */
static Effect refresh(State &s, const Menu *menu) {
  const Menu *old = s.menu;
  s.menu = menu;
  Mode &m = s.mode;
  if (m.kind == Mode::LOADING) { s.sec = 0; return goHome(s, 0); }  // reached only for the awaited case (see step)
  if (menu->caseId != old->caseId) return goHome(s);
  if (m.kind == Mode::OFFSET) { if (m.back) m.back = std::make_shared<Mode>(refreshedMode(old, menu, *m.back, s.sec)); return NOEFF; }
  s.mode = refreshedMode(old, menu, m, s.sec);
  return NOEFF;
}

/** Back from Last 5 entries or Switch case: the Case list, with the cursor on the item just left. */
static Effect backToCase(State &s, Mode::Kind kind) {
  Node::Kind want = kind == Mode::LAST ? Node::LAST : Node::CASE;
  for (size_t k = 0; k < s.menu->home.size(); k++) {
    const std::vector<Node> &ch = s.menu->home[k].children;
    for (size_t j = 0; j < ch.size(); j++) if (ch[j].kind == want) {
      s.sec = (int)k;
      Mode n; n.kind = Mode::LIST; n.path = {s.menu->home[k].id}; n.i = (int)j + 1; return toMode(s, n);
    }
  }
  return goHome(s);
}

/** An Offset over a Confirm whose item vanished, or opened from a list row that vanished, cannot store. */
static bool offsetGone(const State &s, const Mode &m) {
  if (m.back && m.back->kind == Mode::CONFIRM && m.back->gone) return true;
  if (!m.hasSrc) return false;
  for (const Node &n : listAt(*s.menu, m.srcPath)) if (n.id == m.srcId && n.kind != Node::LAST && n.kind != Node::CASE) return false;
  return true;
}
/** Where an Offset over a vanished item returns: the Confirm it came from (marked gone), or the nearest list level that still exists, else Home on the section. */
static Effect offsetBack(State &s, const Mode &m) {
  if (!m.hasSrc || (m.back && m.back->kind == Mode::CONFIRM)) { Mode b = *m.back; return toMode(s, b); }
  for (int k = (int)m.srcPath.size(); k >= 1; k--) {
    std::vector<String> prefix(m.srcPath.begin(), m.srcPath.begin() + k);
    if (!pathExists(*s.menu, prefix)) continue;
    int len = (int)listAt(*s.menu, prefix).size();
    int want = (k == (int)m.srcPath.size() && m.back && m.back->kind == Mode::LIST) ? m.back->i : 1;
    Mode n; n.kind = Mode::LIST; n.path = prefix; n.i = len ? min(max(want, 1), len) : 0; return toMode(s, n);
  }
  return goHome(s);
}

static Effect undoSeq(State &s, int seq) {
  for (Done &d : s.done) if (d.seq == seq) d.undone = true;
  goHome(s);
  Effect e; e.kind = Effect::UNDO; e.seq = seq; return e;
}

/** Swipes move and go back; they never reach store() or an undo or a switch. */
static Effect swipe(State &s, const String &dir) {
  Mode &m = s.mode;
  std::vector<Item> items; itemsOf(s, items);
  int sign = dir == "up" ? 1 : -1;
  if (dir == "right") {
    if (m.kind == Mode::LIST) return backFrom(s, std::vector<String>(m.path));
    if (m.kind == Mode::CONFIRM) return backFromConfirm(s, Mode(m));
    if (m.kind == Mode::OFFSET) { Mode b = *m.back; return toMode(s, b); }
    if (m.kind == Mode::CANCEL) { Mode n; n.kind = Mode::LAST; n.i = 0; return toMode(s, n); }
    if (m.kind == Mode::HOME) return s.menu->home.empty() ? NOEFF : goHome(s, wrap(m.i + 1, (int)s.menu->home.size()));  // next section
    if (m.kind == Mode::LAST || m.kind == Mode::CASE) return backToCase(s, m.kind);
    if (m.kind == Mode::RESULT) return goHome(s);
    return NOEFF;
  }
  if (dir == "left") {
    if (m.kind != Mode::HOME) return NOEFF;
    return s.menu->home.empty() ? NOEFF : goHome(s, wrap(m.i - 1, (int)s.menu->home.size()));  // previous section
  }
  if (m.kind == Mode::CONFIRM) {
    const Node *node = heldNode(s, m);
    if (node && node->kind == Node::ADJUST && !m.gone) m.option = min((int)node->options.size() - 1, max(0, m.option + sign));
    return NOEFF;
  }
  if (m.kind == Mode::OFFSET) { m.i = wrap(m.i + sign, (int)items.size()); return NOEFF; }
  if (m.kind == Mode::HOME) { if (items.empty()) return NOEFF; m.i = wrap(m.i - sign, (int)items.size()); return NOEFF; }  // one section: up = previous, down = next
  if (m.kind == Mode::LIST || m.kind == Mode::LAST || m.kind == Mode::CASE) {
    if (items.empty()) return NOEFF;
    m.i = wrap(m.i + sign * PAGE, (int)items.size());
    if (m.kind == Mode::CASE) m.confirm = -1;
    return NOEFF;
  }
  return NOEFF;
}

static Effect button(State &s, const String &id, int64_t now) {
  Mode &m = s.mode;
  if (m.kind == Mode::CONFIRM) {
    const Node *node = heldNode(s, m);
    if (id == "back") return backFromConfirm(s, Mode(m));
    if (!node || m.gone) return NOEFF;
    if (id == "save") return effStore(s, pendingOf(*node, m.option), m.offsetMin, now);
    // A step button changes the value only (never stores): clamped to the options range, landing on the nearest option.
    if (id.startsWith("step:") && node->kind == Node::ADJUST && isTotal(*node)) {
      double want = node->options[m.option] + id.substring(5).toDouble();
      int best = 0;
      for (size_t k = 0; k < node->options.size(); k++) if (fabs(node->options[k] - want) < fabs(node->options[best] - want)) best = (int)k;
      m.option = best;
      return NOEFF;
    }
  } else if (m.kind == Mode::OFFSET) {
    if (id == "save") { if (offsetGone(s, m)) { Mode c = m; return offsetBack(s, c); } return effStore(s, m.pending, m.i < (int)s.menu->offsets.size() ? s.menu->offsets[m.i] : 0, now); }
  } else if (m.kind == Mode::RESULT) {
    if (id == "undo" && m.result != 2) {
      if (m.arm && now < m.arm) return undoSeq(s, m.entrySeq);
      m.arm = now + ARM_MS; return NOEFF;
    }
  } else if (m.kind == Mode::CANCEL) {
    if (id == "cancel") {
      for (Done &d : s.done) if (d.seq == m.seq) d.undone = true;
      int seq = m.seq;
      Mode n; n.kind = Mode::LAST; n.i = 0; s.mode = n;
      Effect e; e.kind = Effect::UNDO; e.seq = seq; return e;
    }
    if (id == "keep") { Mode n; n.kind = Mode::LAST; n.i = 0; return toMode(s, n); }
  } else if (m.kind == Mode::CASE) {
    const CaseItem *c = (m.confirm >= 0 && m.confirm < (int)s.cases.size()) ? &s.cases[m.confirm] : nullptr;
    if (id == "switch" && c) {
      if (c->id == s.menu->caseId) return goHome(s);
      Effect e; e.kind = Effect::SWITCH_CASE; e.caseId = c->id; e.req = ++s.reqCounter;
      Mode n; n.kind = Mode::LOADING; n.caseId = c->id; n.req = e.req; s.mode = n;
      return e;
    }
  }
  return NOEFF;
}

static Effect step(State &s, const Input &in, int64_t now) {
  if (in.type == Input::ACK) return ack(s, in);
  if (in.type == Input::CASES) { s.cases = in.cases; return NOEFF; }
  if (in.type == Input::UNDO_ACK) return undoAck(s, in, now);
  if (in.type == Input::MENU) {
    // Another case's menu is taken only while a confirmed switch to that case is loading; stale replies (other request id) are dropped.
    const Mode &lm = s.mode;
    bool other = in.menu->caseId != s.menu->caseId;
    if (lm.kind == Mode::LOADING) {
      if (in.menu->caseId != lm.caseId) return NOEFF;
      if (in.req != 0 && in.req != lm.req) return NOEFF;
      return refresh(s, in.menu);
    }
    if (other) return NOEFF;
    if (in.req != 0) return NOEFF;
    return refresh(s, in.menu);
  }
  Mode &m = s.mode;
  if (m.kind == Mode::LOADING) return NOEFF;
  // The undo window is checked now, not only on a tick: after 10 s any input just leaves the Result (a hold does not undo).
  if (m.kind == Mode::RESULT && in.type != Input::TICK && now >= m.until) return goHome(s);
  if (in.type == Input::TICK) {
    if (m.kind != Mode::RESULT) return NOEFF;
    if (now >= m.until) return goHome(s);
    if (m.arm && now >= m.arm) m.arm = 0;
    return NOEFF;
  }
  if (in.type == Input::TOUCH_HOLD) {
    // A touch long-press may only open Offset where a knob hold would; it never undoes, cancels, leaves or switches.
    if (m.kind == Mode::CONFIRM) {
      const Node *node = heldNode(s, m);
      if (!node || m.gone) return NOEFF;
      Mode o; o.kind = Mode::OFFSET; o.pending = pendingOf(*node, m.option); o.i = 0; o.back = std::make_shared<Mode>(m);
      return toMode(s, o);
    }
    if (m.kind == Mode::HOME || m.kind == Mode::LIST) {
      std::vector<Item> its; itemsOf(s, its);
      if (m.i < (int)its.size() && its[m.i].node && its[m.i].node->kind == Node::ENTRY) {
        const Node &n = *its[m.i].node;
        Mode o; o.kind = Mode::OFFSET; o.pending.label = n.label; o.pending.line = n.line; o.pending.body = n.body; o.i = 0; o.back = std::make_shared<Mode>(m); o.hasSrc = true; o.srcPath = m.kind == Mode::LIST ? m.path : std::vector<String>(); o.srcId = n.id;
        return toMode(s, o);
      }
    }
    return NOEFF;
  }
  if (in.type == Input::SWIPE) return swipe(s, in.s);
  if (in.type == Input::BUTTON) return button(s, in.s, now);

  // The result screen: hold undoes, any turn, press or tap leaves.
  if (m.kind == Mode::RESULT) {
    if (in.type == Input::HOLD) return m.result == 2 ? goHome(s) : undoSeq(s, m.entrySeq);
    if (in.type == Input::TURN || in.type == Input::PRESS || in.type == Input::TAP) return goHome(s);
    return NOEFF;
  }

  if (m.kind == Mode::CONFIRM) {
    const Node *node = heldNode(s, m);
    if (m.gone || !node) return (in.type == Input::PRESS || in.type == Input::HOLD) ? backFromConfirm(s, Mode(m)) : NOEFF;  // knob press/hold go Back; turn and touchHold do nothing
    if (in.type == Input::TURN) {
      if (node->kind == Node::ADJUST) m.option = min((int)node->options.size() - 1, max(0, m.option + in.dir));
      return NOEFF;
    }
    if (in.type == Input::PRESS) return effStore(s, pendingOf(*node, m.option), m.offsetMin, now);
    if (in.type == Input::HOLD) {
      Mode o; o.kind = Mode::OFFSET; o.pending = pendingOf(*node, m.option); o.i = 0; o.back = std::make_shared<Mode>(m);
      return toMode(s, o);
    }
    return NOEFF;  // a tap on the body of Confirm does nothing; "Save" is a button
  }

  if (m.kind == Mode::CANCEL) {
    if (in.type == Input::PRESS) {
      int seq = m.seq;
      for (Done &d : s.done) if (d.seq == seq) d.undone = true;
      Mode n; n.kind = Mode::LAST; n.i = 0; s.mode = n;
      Effect e; e.kind = Effect::UNDO; e.seq = seq; return e;
    }
    if (in.type == Input::TURN || in.type == Input::HOLD) { Mode n; n.kind = Mode::LAST; n.i = 0; return toMode(s, n); }
    return NOEFF;
  }

  std::vector<Item> items; itemsOf(s, items);
  int i = m.i;
  auto setI = [&](int n) { m.i = n; if (m.kind == Mode::CASE) m.confirm = -1; };

  if (in.type == Input::TURN) {
    if (!items.empty()) setI(wrap(i + in.dir, (int)items.size()));
    return NOEFF;
  }

  if (in.type == Input::TAP) {
    int pos = in.index;
    if (pos < 0 || pos >= (int)items.size()) return NOEFF;
    if (m.kind == Mode::HOME || m.kind == Mode::LIST) {
      setI(pos);
      std::vector<String> path = m.path;
      return pressItem(s, items[pos], m.kind == Mode::HOME ? nullptr : &path, now, true);
    }
    if (m.kind == Mode::OFFSET) { setI(pos); return NOEFF; }  // selects; "Save" stores
    if (m.kind == Mode::LAST) {
      auto st = standing(s);
      if (pos < (int)st.size()) { Mode n; n.kind = Mode::CANCEL; n.seq = st[pos]->seq; return toMode(s, n); }
      return NOEFF;
    }
    if (m.kind == Mode::CASE) {
      if (pos < (int)s.cases.size()) { Mode n; n.kind = Mode::CASE; n.i = pos; n.confirm = pos; return toMode(s, n); }  // asks; "Switch" confirms
      return NOEFF;
    }
    return NOEFF;
  }

  if (in.type == Input::PRESS) {
    if (m.kind == Mode::HOME) return i < (int)items.size() ? pressItem(s, items[i], nullptr, now, false) : NOEFF;
    if (m.kind == Mode::LIST) { std::vector<String> path = m.path; return i < (int)items.size() ? pressItem(s, items[i], &path, now, false) : NOEFF; }
    if (m.kind == Mode::OFFSET) { if (offsetGone(s, m)) { Mode c = m; return offsetBack(s, c); } return effStore(s, m.pending, i < (int)s.menu->offsets.size() ? s.menu->offsets[i] : 0, now); }
    if (m.kind == Mode::LAST) {
      auto st = standing(s);
      if (i < (int)st.size()) { Mode n; n.kind = Mode::CANCEL; n.seq = st[i]->seq; return toMode(s, n); }
      return NOEFF;
    }
    if (m.kind == Mode::CASE) {
      if (i >= (int)s.cases.size()) return NOEFF;
      CaseItem c = s.cases[i];
      if (m.confirm != i) { Mode n; n.kind = Mode::CASE; n.i = i; n.confirm = i; return toMode(s, n); }
      if (c.id == s.menu->caseId) return goHome(s);
      Effect e; e.kind = Effect::SWITCH_CASE; e.caseId = c.id; e.req = ++s.reqCounter;
      Mode n; n.kind = Mode::LOADING; n.caseId = c.id; n.req = e.req; s.mode = n;
      return e;
    }
    return NOEFF;
  }

  if (in.type == Input::HOLD) {
    if (m.kind == Mode::OFFSET) { Mode b = *m.back; return toMode(s, b); }
    if (m.kind == Mode::HOME || m.kind == Mode::LIST) {
      if (i < (int)items.size() && items[i].node && items[i].node->kind == Node::ENTRY) {
        const Node &n = *items[i].node;
        Mode o; o.kind = Mode::OFFSET; o.pending.label = n.label; o.pending.line = n.line; o.pending.body = n.body; o.i = 0; o.back = std::make_shared<Mode>(m); o.hasSrc = true; o.srcPath = m.kind == Mode::LIST ? m.path : std::vector<String>(); o.srcId = n.id;
        return toMode(s, o);
      }
      return NOEFF;
    }
    if (m.kind == Mode::LAST || m.kind == Mode::CASE) return backToCase(s, m.kind);
  }
  return NOEFF;
}

// ---- the screen -------------------------------------------------------------------------------------------------------------------
struct ScreenItem { int index; String text; bool selected; };
struct ScreenSection { int index; String label, icon; bool selected; bool hasTotal; double total; };
struct ScreenButton { String id, label; };
struct Screen {
  String header, title, hint, value, icon;  // icon: the section icon (Tabler name) shown small at the top of a list
  std::vector<ScreenSection> sections;  // Home only: the icon ring
  bool hasValue = false;
  std::vector<ScreenItem> items;
  int selected = 0;
  std::vector<ScreenButton> buttons;
  int ring = 0;  // 0 none, 1 green, 2 amber, 3 red
  String key() const {
    String k = header + "|" + icon + "|" + title + "|" + hint + "|" + value + "|" + selected + "|" + ring;
    for (auto &x : sections) k += "|s:" + String(x.index) + (x.selected ? "*" : "") + x.icon + (x.hasTotal ? String(x.total) : String(""));
    for (auto &i : items) k += "|" + String(i.index) + (i.selected ? "*" : "") + i.text;
    for (auto &b : buttons) k += "|b:" + b.id + b.label;
    return k;
  }
};

static std::vector<ScreenItem> windowOf(const std::vector<Item> &all, int sel) {
  int n = (int)all.size();
  int start = max(0, min(n - WINDOW, sel - 2));
  std::vector<ScreenItem> r;
  for (int k = start; k < min(n, start + WINDOW); k++) r.push_back({k, all[k].text, k == sel});
  return r;
}

static Screen screen(const State &s) {
  const Mode &m = s.mode;
  Screen sc; sc.header = s.menu->caseLabel;
  switch (m.kind) {
    case Mode::HOME: case Mode::LIST: {
      std::vector<Item> all; itemsOf(s, all);
      const Node *node = (m.i >= 0 && m.i < (int)all.size()) ? all[m.i].node : nullptr;
      String hint;
      if (s.menu->signedRec && m.kind == Mode::HOME) hint = "entries are refused";
      else if (!node) hint = "press: back";
      else if (node->kind == Node::ENTRY) hint = "press: store \xC2\xB7 hold: time";
      else if (node->kind == Node::ADJUST) hint = "press: set amount";
      else hint = "press: open";
      String title = "Menu";
      if (m.kind == Mode::LIST && !m.path.empty()) for (const Node &n : s.menu->home) if (n.id == m.path[0]) { sc.icon = n.icon; break; }
      if (m.kind == Mode::HOME) title = s.menu->signedRec ? "Record signed" : "Menu";
      else {
        std::vector<String> parent(m.path.begin(), m.path.end() - 1);
        for (const Node &n : listAt(*s.menu, parent)) if ((n.kind == Node::LIST || n.kind == Node::SECTION) && n.id == m.path.back()) { title = n.label; break; }
      }
      sc.title = title; sc.items = windowOf(all, m.i); sc.selected = m.i; sc.hint = hint;
      if (m.kind == Mode::HOME) {
        auto total = [](const Node &n, double &v, String &unit) { if (!n.direct || n.children.empty() || n.children[0].kind != Node::ADJUST) return false; const Node &c = n.children[0]; v = c.options[c.index]; unit = c.unit_label; return true; };
        for (size_t k = 0; k < s.menu->home.size(); k++) {
          const Node &n = s.menu->home[k]; double v = 0; String u;
          bool has = total(n, v, u);
          sc.sections.push_back({(int)k, n.label, n.icon, (int)k == m.i, has, v});
          if (has && (int)k == m.i) { sc.value = String("so far ") + fmtNum(v) + " " + u; sc.hasValue = true; }
        }
      }
      return sc;
    }
    case Mode::CONFIRM: {
      const Node *node = heldNode(s, m);
      sc.title = "Confirm"; sc.hint = "press: store \xC2\xB7 hold: time";
      if (m.gone || !node) { sc.hint = "swipe right: back"; sc.value = "This item changed, go back"; sc.hasValue = true; sc.buttons.push_back({"back", "Back"}); return sc; }
      sc.value = pendingOf(*node, m.option).line; sc.hasValue = true;
      if (node && node->kind == Node::ADJUST && isTotal(*node)) {
        sc.buttons.push_back({"step:-50", "\xE2\x88\x92" "50"}); sc.buttons.push_back({"step:50", "+50"});
        sc.buttons.push_back({"step:100", "+100"}); sc.buttons.push_back({"step:250", "+250"});
      }
      sc.buttons.push_back({"save", "Save"}); sc.buttons.push_back({"back", "Back"});
      return sc;
    }
    case Mode::OFFSET: {
      std::vector<Item> all; itemsOf(s, all);
      sc.title = "When?"; sc.items = windowOf(all, m.i); sc.selected = m.i; sc.hint = "press: store \xC2\xB7 hold: back";
      sc.value = m.pending.line; sc.hasValue = true; sc.buttons.push_back({"save", "Save"}); return sc;
    }
    case Mode::RESULT: {
      sc.title = m.undoRefusal ? "Not undone" : m.result == 0 ? "Saved" : m.result == 1 ? "Queued" : "Not saved";
      sc.hint = m.result == 2 ? "press: leave" : "hold: undo";
      sc.value = m.result == 2 ? m.line : m.line + " at " + m.clock; sc.hasValue = true;
      if (m.result != 2) sc.buttons.push_back({"undo", m.arm ? String("Undo \xE2\x80\x94 sure?") : String("Undo")});
      sc.ring = m.result == 0 ? 1 : m.result == 1 ? 2 : 3;
      return sc;
    }
    case Mode::LAST: {
      std::vector<Item> all; itemsOf(s, all);
      sc.title = "Last entries";
      if (!all.empty()) sc.items = windowOf(all, m.i); else sc.items.push_back({0, "None yet", true});
      sc.selected = m.i; sc.hint = "press: choose \xC2\xB7 hold: leave"; return sc;
    }
    case Mode::CANCEL: {
      const Done *d = nullptr; for (const Done &x : s.done) if (x.seq == m.seq) { d = &x; break; }
      sc.title = "Cancel this entry?"; sc.hint = "press: cancel entry"; sc.value = d ? d->clock + " " + d->line : String(""); sc.hasValue = true;
      sc.buttons.push_back({"cancel", "Cancel entry"}); sc.buttons.push_back({"keep", "Back"}); return sc;
    }
    case Mode::CASE: {
      std::vector<Item> all; itemsOf(s, all);
      sc.title = "Case"; sc.items = windowOf(all, m.i); sc.selected = m.i;
      sc.hint = m.confirm < 0 ? "press: choose" : "press again: switch";
      if (m.confirm >= 0) sc.buttons.push_back({"switch", "Switch"});
      return sc;
    }
    case Mode::LOADING: sc.title = "Switching"; sc.hint = "wait"; return sc;
  }
  return sc;
}

}  // namespace nav
