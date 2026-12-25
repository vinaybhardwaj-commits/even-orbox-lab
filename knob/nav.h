// C++ port of src/lib/knob/nav.ts (t4 demo/knob-late @ 7800c1d: A10, A10b, held entries, refused cancels, version 6 "a message cannot be missed"), rule for rule. Pure logic, no I/O.
// Function and rule order follow the TypeScript file so the two can be diffed by eye. ref/nav.ts is the reference.
// Differences forced by C++: the state is mutated in place (TS builds new objects); times are int64 ms; the menu is a pointer owned by the host; a missing
// arm time is 0 (TS null); times that TS may leave out have a flag (hasSince, hasHand); TS HOLD_MS is HOLD_BEGAN_MS here (knob.ino has a macro HOLD_MS); a String cannot be absent ("" for no error or label; `stands` has the flag hasStands, because an empty reason is still one);
// a notice without a body has hasBody false, one that Home did not show by itself has i = -1; Done has no `ids` (the knob never shows them).
// The rules for the host are in the header of ref/nav.ts. tools/host/nav-diff.sh compares this file with ref/nav.ts.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <memory>
#include <vector>
#include "menu.h"

namespace nav {

static const int64_t RESULT_MS = 10000, ARM_MS = 3000, NOTICE_MS = 3000;
static const int64_t READ_MS = 1000, QUIET_MS = 1500, IDLE_MS = 60000;
static const int64_t HOLD_BEGAN_MS = 1000;  // TS HOLD_MS: a hold or touchHold began this long before its event
static const int PAGE = 5, WINDOW = 5;
static const int KEEP = 60;  // rows of plainly stored entries the knob keeps

struct Pending { String label, line, body; };
struct Done { int seq = 0; String caseId, line, clock; int status = 0; /*0 queued 1 saved 3 held (the server refused it: the knob keeps it)*/ bool undone = false; String error; String label; /*the label of the case on screen at the press*/ String stands; bool hasStands = false; /*a cancel was refused: the entry stands in the record, and this is why*/ bool told = false; /*the knob has shown that this row needs a look*/ };

struct Mode {
  enum Kind { HOME, LIST, CONFIRM, OFFSET, RESULT, LAST, CANCEL, NOTICE, HELD } kind = HOME;
  int i = 0;                       // home, list, offset, last; notice: the Home cursor to come back to, -1 when Home did not show it by itself
  std::vector<String> path;        // list, confirm
  String id;                       // confirm
  int option = 0, offsetMin = 0;   // confirm
  Pending pending;                 // offset
  std::shared_ptr<Mode> back;      // offset
  bool hasSrc = false; std::vector<String> srcPath; String srcId;  // offset opened from a list row: the list path and row id, checked against the menu before anything is stored
  int result = 1;                  // result: 0 saved 1 queued 2 refused
  String line, clock;              // result
  int entrySeq = 0;                // result
  int64_t until = 0;               // result, notice: until_ms
  int64_t arm = 0;                 // result, held: Undo or Remove armed until this time (0 = not armed)
  bool calm = false;               // refused result, Home's own notice: past `until`, the words stay and the red ring goes
  int64_t since = 0; bool hasSince = false;  // held: it replaced the Cancel screen by itself
  int seq = 0;                     // cancel, held
  String text;                     // notice: its title
  String body; bool hasBody = false;  // notice: an entry (or entries) that need a look
  std::shared_ptr<Node> held;      // confirm: the node, kept even if the menu refreshes
  bool gone = false;               // confirm: the item is no longer in the menu (nothing can be saved)
};

struct State {
  const Menu *menu = nullptr;
  int tzMin = 330;
  int seq = 0;
  std::vector<Done> done;          // newest first
  Mode mode;
  int sec = 0;                     // the Home section last entered; Home returns to it after a store, an undo, a Result timeout, or leaving Last or Case
  bool noCase = false;             // the gateway said there is no active case (also set by the host when linked with only the baked demo menu)
  int64_t hand = 0; bool hasHand = false;  // the time of the last input of the hands; only step() sets it
};

struct Input {
  enum Type { TURN, PRESS, HOLD, TAP, SWIPE, BUTTON, TICK, ACK, UNDO_ACK, MENU, NO_CASE, TOUCH_HOLD } type = TICK;
  int dir = 0;                     // turn +1/-1
  int index = 0;                   // tap
  String s;                        // swipe: left|right|up|down ; button id
  int seq = 0; bool ok = false; String error;       // ack, undo_ack
  const Menu *menu = nullptr;      // menu
};

struct Effect {
  enum Kind { NONE, STORE, UNDO, SEEN } kind = NONE;
  String caseId, body, line;       // store
  int t_offset_min = 0, seq = 0;   // store; undo and seen use seq
};

/** A store effect for the baked demo menu (caseId "demo:..."): the host writes nothing to the queue for it and never sends it. */
static bool demoStore(const Effect &e) { return e.kind == Effect::STORE && e.caseId.startsWith("demo:"); }

/** `done`: the entries still on the knob, newest first (the host puts them back after a restart). */
static State initial(const Menu *menu, int tzMin = 330, int seq = 0, const std::vector<Done> &done = std::vector<Done>()) {
  State s; s.menu = menu; s.tzMin = tzMin; s.seq = seq; s.done = done; s.mode.kind = Mode::HOME; s.mode.i = 0; return s;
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
/** The Case section's own id: the section that holds Last 5 entries. */
static String caseSection(const Menu &menu) {
  for (const Node &n : menu.home) for (const Node &c : n.children) if (c.kind == Node::LAST) return n.id;
  return String("");
}
/** No hand touched the knob for `ms`. A time in the future means that the clock was put back. */
static bool noHand(const State &s, int64_t now, int64_t ms) { return !s.hasHand || s.hand > now || now - s.hand >= ms; }
/** A list, Last or a held screen that was touched and then left for IDLE_MS. A held screen that replaced the Cancel screen and was not touched since it could be read is a message. */
static bool leftAlone(const State &s, int64_t now) {
  const Mode &m = s.mode;
  return s.hasHand && now - s.hand >= IDLE_MS && (m.kind == Mode::LIST || m.kind == Mode::LAST || (m.kind == Mode::HELD && (!m.hasSince || s.hand >= m.since + READ_MS)));
}
/** This mode is a message, and the input of the hands began before it had stood for READ_MS. */
static bool justCameUp(const Mode &m, const Input &in, int64_t now) {
  int64_t since;
  if (m.kind == Mode::NOTICE) since = m.until - (m.hasBody ? RESULT_MS : NOTICE_MS);
  else if (m.kind == Mode::RESULT && m.result == 2) since = m.until - RESULT_MS;
  else if (m.kind == Mode::HELD && m.hasSince) since = m.since;
  else return false;
  const int64_t began = in.type == Input::HOLD || in.type == Input::TOUCH_HOLD ? now - HOLD_BEGAN_MS : now;
  return now >= since && began < since + READ_MS;
}
/** The entry was not sent, or it stands in the record although it was cancelled. */
static bool needsLook(const Done &d) { return !d.undone && (d.status == 3 || d.hasStands); }
/** " Â· 2 not sent", the ending of the title of Last and of the row that opens it; "" when nothing needs a look. */
static String lookText(const State &s) {
  int look = 0, held = 0;
  for (const Done &d : s.done) if (needsLook(d)) { look++; if (d.status == 3) held++; }
  if (!look) return String("");
  return String(" \xC2\xB7 ") + String(look) + " " + (held == look ? "not sent" : held ? "to check" : "not undone");
}
static String nodeText(const Node &n, const State &s) {
  if (n.kind == Node::LAST) return String("Last 5 entries") + lookText(s);
  if (n.kind == Node::CASE) return s.noCase ? String("No active case") : s.menu->caseLabel;
  if (n.kind == Node::LIST) return n.label + " \xE2\x80\xBA";  // ›
  return n.label;
}
static String keyOf(const Node &n) { return n.kind == Node::LAST ? String("last") : n.kind == Node::CASE ? String("case") : n.id; }

struct Item { String text; const Node *node = nullptr; bool back = false; bool held = false; };

/** Last: first every row that needs a look (any case, no limit), then at most 5 other entries of the case on screen that are not undone. Both newest first. */
static std::vector<const Done *> lastRows(const State &s) {
  std::vector<const Done *> r;
  for (const Done &d : s.done) if (needsLook(d)) r.push_back(&d);
  int n = 0;
  for (const Done &d : s.done) {
    if (n >= 5) break;
    if (!needsLook(d) && !d.undone && d.caseId == s.menu->caseId) { r.push_back(&d); n++; }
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
  if (v == floor(v) && fabs(v) < 1e15) snprintf(b, sizeof b, "%lld", (long long)v); else snprintf(b, sizeof b, "%.7g", v);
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
  if (m.kind == Mode::HOME) { for (const Node &n : s.menu->home) out.push_back({nodeText(n, s), &n, false}); return true; }
  if (m.kind == Mode::LIST) {
    out.push_back({String("\xE2\x80\xB9 Back"), nullptr, true});  // ‹ Back
    for (const Node &n : listAt(*s.menu, m.path)) out.push_back({nodeText(n, s), &n, false});
    return true;
  }
  if (m.kind == Mode::OFFSET) { for (int n : s.menu->offsets) out.push_back({n == 0 ? String("Now") : String(n) + " min ago", nullptr, false}); return true; }
  // The round screen cuts a long row at its end, so a row that needs a look has no extra words: its colour, the title and the hint say what it is.
  if (m.kind == Mode::LAST) { for (const Done *d : lastRows(s)) out.push_back({d->clock + " " + d->line, nullptr, false, needsLook(*d)}); return true; }
  return false;
}

// ---- the step -------------------------------------------------------------------------------------------------------------------
static Effect NOEFF;
static const Node *heldNode(const State &s, const Mode &m) { return m.held ? m.held.get() : confirmNode(*s.menu, m.path, m.id); }
/** Cuts the oldest plain rows (saved, not undone, without `stands`) beyond KEEP. Every other row stays. */
static void capped(std::vector<Done> &done) {
  int plain = 0; size_t to = 0;
  for (size_t k = 0; k < done.size(); k++) {
    const Done &d = done[k];
    if (!(d.status != 1 || d.undone || d.hasStands || ++plain <= KEEP)) continue;
    if (to != k) done[to] = done[k];
    to++;
  }
  done.resize(to);
}
static Effect effStore(State &s, const Pending &pin, int offsetMin, int64_t now) {
  const Pending p = pin;  // a copy: pin may be s.mode.pending, and s.mode is replaced below (B1: an Offset store sent an empty body and line)
  if (s.noCase) return NOEFF;  // no active case: nothing stores
  int seq = s.seq + 1;
  String clock = clockOf(now - (int64_t)offsetMin * 60000, s.tzMin);
  Done d; d.seq = seq; d.caseId = s.menu->caseId; d.line = p.line; d.clock = clock; d.status = 0; d.undone = false; d.label = s.menu->caseLabel;
  s.seq = seq;
  s.done.insert(s.done.begin(), d);
  capped(s.done);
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
    if (s.noCase && node->id != caseSection(*s.menu)) return NOEFF;  // no active case: only the read-only Case section opens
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
  return NOEFF;  // the active-case row is read only
}

static const char *RECORD_SIGNED = "record_signed";
// The server's text goes into a screen whose lines mean something, so each run of its control characters (line breaks, tabs) becomes one space.
static String reasonOf(const String &error) {
  if (error == "case_closed") return "case closed";
  if (error == RECORD_SIGNED) return "record signed";
  if (!error.length()) return "refused";
  String r; bool run = false;
  for (size_t k = 0; k < error.length(); k++) {
    char c = error[k];
    bool control = (uint8_t)c < 0x20 || c == 0x7f;
    if (!control) r += c; else if (!run) r += ' ';
    run = control;
  }
  return r;
}
/** Under a refusal: where the entry is now. */
static const char *KEPT = "Kept in Case, Last 5 entries";
/** The words for a row that needs a look: the heading and three lines. A held row of another case names it, so nobody enters the dose again for the patient on the table. */
static void noticeOf(const Done &d, const State &s, String &text, String &body) {
  String head = d.clock + " " + d.line;
  if (d.status == 3) {
    text = "Not sent";
    const bool other = s.noCase || d.caseId != s.menu->caseId;
    body = head + "\n" + (other && d.label.length() ? String("Case: ") + d.label : String(KEPT)) + "\nReason: " + reasonOf(d.error);
    return;
  }
  text = "Not undone"; body = head + "\nReason: " + d.stands + (d.label.length() ? String("\nCase: ") + d.label : String(""));
}
/** The host's answer for an entry: ok stores it, anything else holds it on the knob. */
static Effect ack(State &s, const Input &in, int64_t now) {
  Mode &m = s.mode;
  // The person is looking at this entry, so a refusal of it counts as told.
  bool watched = (m.kind == Mode::RESULT && m.entrySeq == in.seq) || ((m.kind == Mode::HELD || m.kind == Mode::CANCEL) && m.seq == in.seq);
  const Done *entry = nullptr;
  for (Done &d : s.done) if (d.seq == in.seq) {
    d.status = in.ok ? 1 : 3; d.error = in.ok ? String("") : in.error; d.told = !in.ok && (watched || d.told);
    if (!entry) entry = &d;
  }
  // The held screen of this entry: stored after all, so it becomes the Result. Refused again, it stays and shows the new reason.
  if (m.kind == Mode::HELD && m.seq == in.seq && in.ok && entry) {
    Mode r; r.kind = Mode::RESULT; r.result = 0; r.line = entry->line; r.clock = entry->clock; r.entrySeq = entry->seq; r.until = now + RESULT_MS;
    return toMode(s, r);
  }
  // The Cancel screen of an entry that is refused just now: it becomes the held screen, so the person sees what happened and a press cannot remove the only copy.
  if (m.kind == Mode::CANCEL && m.seq == in.seq && !in.ok) { Mode h; h.kind = Mode::HELD; h.seq = m.seq; h.since = now; h.hasSince = true; return toMode(s, h); }
  if (m.kind != Mode::RESULT || m.entrySeq != in.seq) return NOEFF;
  // A refusal starts the 10 s again, so there is time to read it. A repeated one changes nothing: the words come from the row.
  if (!in.ok) {
    if (m.result != 2) { m.result = 2; m.until = now + RESULT_MS; }
    return NOEFF;
  }
  // Stored after all: a new Result with the whole 10 s, without what the refused one had (`calm`, `arm`).
  if (m.result == 2) {
    Mode r; r.kind = Mode::RESULT; r.result = 0; r.line = m.line; r.clock = m.clock; r.entrySeq = m.entrySeq; r.until = now + RESULT_MS;
    return toMode(s, r);
  }
  m.result = 0;
  return NOEFF;
}
/** The answer for a cancel. ok: the row is finished with. Refused: the entry stands although a person cancelled it, so the row comes back. No screen changes here. */
static Effect undoAck(State &s, const Input &in) {
  // An ok also ends a refused cancel: the cancel went out twice and the second send worked.
  if (in.ok) {
    for (size_t k = s.done.size(); k-- > 0;) { const Done &d = s.done[k]; if (d.seq == in.seq && (d.undone || (d.hasStands && d.status != 3))) s.done.erase(s.done.begin() + k); }
    return NOEFF;
  }
  // A held entry is not in the record: it comes back as held, with nothing to add.
  for (Done &d : s.done) if (d.seq == in.seq && d.undone) {
    d.undone = false;
    if (d.status != 3) { d.stands = reasonOf(in.error); d.hasStands = true; d.told = false; }
  }
  return NOEFF;
}

/** Home (with its cursor on `i`) tells by itself, once, that rows need a look. */
static Effect tell(State &s, int i, int64_t now) {
  std::vector<size_t> news;
  for (size_t k = 0; k < s.done.size(); k++) if (needsLook(s.done[k]) && !s.done[k].told) news.push_back(k);
  if (news.empty()) return NOEFF;
  Mode n; n.kind = Mode::NOTICE; n.until = now + RESULT_MS; n.i = i; n.hasBody = true;
  if (news.size() == 1) noticeOf(s.done[news[0]], s, n.text, n.body);
  else { n.text = String((int)news.size()) + " entries to check"; n.body = "See Case, Last 5 entries"; }
  for (size_t k : news) s.done[k].told = true;
  return toMode(s, n);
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
static Effect refresh(State &s, const Menu *menu, int64_t now) {
  const Menu *old = s.menu;
  s.menu = menu; s.noCase = false;
  Mode &m = s.mode;
  // A menu for another case is a case change (the OR Box set a new active case): an open Confirm or Offset is dropped, nothing confirmed for the old case is stored.
  if (menu->caseId != old->caseId && (m.kind == Mode::CONFIRM || m.kind == Mode::OFFSET)) { Mode n; n.kind = Mode::NOTICE; n.i = -1; n.text = "Case changed"; n.until = now + NOTICE_MS; return toMode(s, n); }
  if (m.kind == Mode::OFFSET) { if (m.back) m.back = std::make_shared<Mode>(refreshedMode(old, menu, *m.back, s.sec)); return NOEFF; }
  s.mode = refreshedMode(old, menu, m, s.sec);
  return NOEFF;
}

/** The gateway says there is no active case: whatever could store is closed; Home says so. */
static Effect noCaseInput(State &s, int64_t now) {
  s.noCase = true;
  const Mode &m = s.mode;
  if (m.kind == Mode::CONFIRM || m.kind == Mode::OFFSET || (m.kind == Mode::LIST && (m.path.empty() || m.path[0] != caseSection(*s.menu)))) { Mode n; n.kind = Mode::NOTICE; n.i = -1; n.text = "No active case"; n.until = now + NOTICE_MS; return toMode(s, n); }
  if (m.kind == Mode::CANCEL) { Mode n; n.kind = Mode::LAST; n.i = 0; return toMode(s, n); }
  return NOEFF;
}

/** Back from Last 5 entries: the Case list, with the cursor on that row. */
static Effect backToCase(State &s) {
  Node::Kind want = Node::LAST;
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

static void markUndone(State &s, int seq) { for (Done &d : s.done) if (d.seq == seq) d.undone = true; }
static Effect undoSeq(State &s, int seq) {
  markUndone(s, seq);
  goHome(s);
  Effect e; e.kind = Effect::UNDO; e.seq = seq; return e;
}
/** Back to the top of Last. */
static Effect backToLast(State &s) { Mode n; n.kind = Mode::LAST; n.i = 0; return toMode(s, n); }
/** Cancel a stored entry, or remove a held one: mark it undone, back to Last, tell the host. */
static Effect undoFromLast(State &s, int seq) {
  markUndone(s, seq);
  backToLast(s);
  Effect e; e.kind = Effect::UNDO; e.seq = seq; return e;
}
/** A press or a tap on a row of Last. A row that needs a look opens what it has to say, also with no active case; another can be cancelled only with an active case. */
static Effect openRow(State &s, const Done *d, int64_t now) {
  if (!d) return NOEFF;
  const int seq = d->seq;
  Mode n; n.seq = seq;
  if (d->status == 3) {
    for (Done &x : s.done) if (x.seq == seq) x.told = true;
    n.kind = Mode::HELD; return toMode(s, n);
  }
  // A refused cancel is said once more in full; after that the row is an ordinary one.
  if (d->hasStands) {
    n.kind = Mode::NOTICE; n.i = -1; n.hasBody = true; n.until = now + RESULT_MS; noticeOf(*d, s, n.text, n.body);
    for (Done &x : s.done) if (x.seq == seq) { x.stands = ""; x.hasStands = false; x.told = false; }
    toMode(s, n);
    Effect e; e.kind = Effect::SEEN; e.seq = seq; return e;
  }
  if (s.noCase) return NOEFF;
  n.kind = Mode::CANCEL; return toMode(s, n);
}

/** Swipes move and go back; they never reach store() or an undo. */
static Effect swipe(State &s, const String &dir) {
  Mode &m = s.mode;
  std::vector<Item> items; itemsOf(s, items);
  int sign = dir == "up" ? 1 : -1;
  if (dir == "right") {
    if (m.kind == Mode::LIST) return backFrom(s, std::vector<String>(m.path));
    if (m.kind == Mode::CONFIRM) return backFromConfirm(s, Mode(m));
    if (m.kind == Mode::OFFSET) { Mode b = *m.back; return toMode(s, b); }
    if (m.kind == Mode::CANCEL || m.kind == Mode::HELD) return backToLast(s);
    if (m.kind == Mode::HOME) return s.menu->home.empty() ? NOEFF : goHome(s, wrap(m.i + 1, (int)s.menu->home.size()));  // next section
    if (m.kind == Mode::LAST) return backToCase(s);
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
  if (m.kind == Mode::LIST || m.kind == Mode::LAST) {
    if (items.empty()) return NOEFF;
    m.i = wrap(m.i + sign * PAGE, (int)items.size());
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
    if (id == "cancel") return undoFromLast(s, m.seq);
    if (id == "keep") return backToLast(s);
  } else if (m.kind == Mode::HELD) {
    if (id == "undo") {
      if (m.arm && now < m.arm) return undoFromLast(s, m.seq);
      m.arm = now + ARM_MS; return NOEFF;
    }
    if (id == "keep") return backToLast(s);
  }
  return NOEFF;
}

/** The seq of the row the cursor of Last is on, or -1. */
static int lastSeq(const State &s) {
  if (s.mode.kind != Mode::LAST) return -1;
  std::vector<const Done *> rows = lastRows(s);
  return s.mode.i >= 0 && s.mode.i < (int)rows.size() ? rows[s.mode.i]->seq : -1;
}
/** An answer or a menu can change the rows of Last while it is open: the cursor stays on the same entry (or on the nearest row when that entry has left the list). */
static void sameRow(State &s, bool wasLast, int seq) {
  if (!wasLast || s.mode.kind != Mode::LAST) return;
  std::vector<const Done *> rows = lastRows(s);
  int at = -1;
  for (size_t k = 0; k < rows.size() && seq >= 0; k++) if (rows[k]->seq == seq) { at = (int)k; break; }
  s.mode.i = at >= 0 ? at : max(0, min(s.mode.i, (int)rows.size() - 1));
}

/** Cases on screen are told apart as in TS: none with no active case. */
static int looks(const State &s) { int n = 0; for (const Done &d : s.done) if (needsLook(d)) n++; return n; }
/** Home's own message is out of date when a row is settled or another case (or none) is on screen: Home tells again what is left. */
static void upToDate(State &s, bool wasNoCase, const String &wasCase, int wasLooks) {
  const Mode &m = s.mode;
  if (m.kind != Mode::NOTICE || m.i < 0) return;
  const bool sameCase = s.noCase == wasNoCase && (s.noCase || s.menu->caseId == wasCase);
  if (sameCase && looks(s) >= wasLooks) return;
  for (Done &d : s.done) if (needsLook(d)) d.told = false;
  goHome(s, m.i);
}

static Effect step(State &s, const Input &in, int64_t now) {
  if (in.type == Input::ACK || in.type == Input::UNDO_ACK || in.type == Input::MENU || in.type == Input::NO_CASE) {
    const bool wasNoCase = s.noCase; const String wasCase = s.menu->caseId; const int wasLooks = looks(s);
    const bool wasLast = s.mode.kind == Mode::LAST; const int seq = lastSeq(s);
    Effect e = in.type == Input::ACK ? ack(s, in, now) : in.type == Input::UNDO_ACK ? undoAck(s, in) : in.type == Input::MENU ? refresh(s, in.menu, now) : noCaseInput(s, now);
    if (in.type != Input::NO_CASE) sameRow(s, wasLast, seq);
    upToDate(s, wasNoCase, wasCase, wasLooks);
    return e;
  }
  Mode &m = s.mode;
  if (in.type != Input::TICK) {
    s.hand = now; s.hasHand = true;  // the one place: every input of the hands, also one that does nothing
    if (justCameUp(m, in, now)) return NOEFF;
  }
  // Any input of the hands leaves a notice (and does nothing else). By itself it ends at `until`, but what Home told stays: it may be the only message of a refusal.
  if (m.kind == Mode::NOTICE) {
    if (in.type != Input::TICK) return goHome(s, m.i);
    if (now < m.until || m.calm) return NOEFF;
    if (m.i < 0) return goHome(s);
    m.calm = true;
    return NOEFF;
  }
  // The undo window is checked now, not only on a tick: after 10 s any input just leaves the Result (a hold does not undo).
  if (m.kind == Mode::RESULT && m.result != 2 && in.type != Input::TICK && now >= m.until) return goHome(s);
  if (in.type == Input::TICK) {
    if (m.kind == Mode::HOME) return noHand(s, now, QUIET_MS) ? tell(s, m.i, now) : NOEFF;
    // Left for a minute with something untold: Home, where the next tick tells it.
    if (leftAlone(s, now)) for (const Done &d : s.done) if (needsLook(d) && !d.told) return goHome(s);
    if (m.kind != Mode::RESULT && m.kind != Mode::HELD) return NOEFF;
    // A refused Result stays until a hand touches the knob, too.
    if (m.kind == Mode::RESULT && now >= m.until) {
      if (m.result != 2) return goHome(s);
      m.calm = true;
      return NOEFF;
    }
    if (m.arm && now >= m.arm) m.arm = 0;
    return NOEFF;
  }
  if (in.type == Input::TOUCH_HOLD) {
    // A touch long-press may only open Offset where a knob hold would; it never undoes, cancels or leaves.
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
    if (in.type == Input::HOLD) {
      if (m.result != 2) return undoSeq(s, m.entrySeq);
      // The hold was meant to undo. A refused entry is still on the knob, so its own screen opens: there a hold removes it.
      for (const Done &d : s.done) if (d.seq == m.entrySeq && d.status == 3 && !d.undone) { Mode h; h.kind = Mode::HELD; h.seq = m.entrySeq; return toMode(s, h); }
      return goHome(s);
    }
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
    if (in.type == Input::PRESS) return undoFromLast(s, m.seq);
    return in.type == Input::TURN || in.type == Input::HOLD ? backToLast(s) : NOEFF;
  }

  // The held screen: hold removes; a press or a turn goes back. A press never removes, because this may be the only copy of the entry.
  if (m.kind == Mode::HELD) {
    if (in.type == Input::HOLD) return undoFromLast(s, m.seq);
    return in.type == Input::PRESS || in.type == Input::TURN ? backToLast(s) : NOEFF;
  }

  std::vector<Item> items; itemsOf(s, items);
  int i = m.i;
  auto setI = [&](int n) { m.i = n; };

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
    if (m.kind == Mode::LAST) { auto rows = lastRows(s); return openRow(s, pos < (int)rows.size() ? rows[pos] : nullptr, now); }
    return NOEFF;
  }

  if (in.type == Input::PRESS) {
    if (m.kind == Mode::HOME) return i < (int)items.size() ? pressItem(s, items[i], nullptr, now, false) : NOEFF;
    if (m.kind == Mode::LIST) { std::vector<String> path = m.path; return i < (int)items.size() ? pressItem(s, items[i], &path, now, false) : NOEFF; }
    if (m.kind == Mode::OFFSET) { if (offsetGone(s, m)) { Mode c = m; return offsetBack(s, c); } return effStore(s, m.pending, i < (int)s.menu->offsets.size() ? s.menu->offsets[i] : 0, now); }
    if (m.kind == Mode::LAST) { auto rows = lastRows(s); return openRow(s, i >= 0 && i < (int)rows.size() ? rows[i] : nullptr, now); }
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
    if (m.kind == Mode::LAST) return backToCase(s);
  }
  return NOEFF;
}

// ---- the screen -------------------------------------------------------------------------------------------------------------------
struct ScreenItem { int index; String text; bool selected; bool held = false; /*a row of Last that was not sent (drawn in amber)*/ };
struct ScreenSection { int index; String label, icon; bool selected; bool hasTotal; double total; };
struct ScreenButton { String id, label; };
struct Screen {
  String header, title, hint, value, icon;  // icon: the section icon (Tabler name) shown small at the top of a list
  std::vector<ScreenSection> sections;  // Home only: the icon ring
  bool hasValue = false;
  bool noCase = false;  // Home: the gateway said there is no active case (the host draws "No active case" in the centre)
  std::vector<ScreenItem> items;
  int selected = 0;
  std::vector<ScreenButton> buttons;
  int ring = 0;  // 0 none, 1 green, 2 amber, 3 red
  String key() const {
    String k = header + "|" + icon + "|" + title + "|" + hint + "|" + value + "|" + selected + "|" + ring + (noCase ? "|nc" : "");
    for (auto &x : sections) k += "|s:" + String(x.index) + (x.selected ? "*" : "") + x.icon + (x.hasTotal ? String(x.total) : String(""));
    for (auto &i : items) k += "|" + String(i.index) + (i.selected ? "*" : "") + (i.held ? "!" : "") + i.text;
    for (auto &b : buttons) k += "|b:" + b.id + b.label;
    return k;
  }
};

static std::vector<ScreenItem> windowOf(const std::vector<Item> &all, int sel) {
  int n = (int)all.size();
  int start = max(0, min(n - WINDOW, sel - 2));
  std::vector<ScreenItem> r;
  for (int k = start; k < min(n, start + WINDOW); k++) r.push_back({k, all[k].text, k == sel, all[k].held});
  return r;
}

static Screen screen(const State &s) {
  const Mode &m = s.mode;
  Screen sc; sc.header = s.noCase ? String("") : s.menu->caseLabel; sc.noCase = s.noCase;
  switch (m.kind) {
    case Mode::HOME: case Mode::LIST: {
      std::vector<Item> all; itemsOf(s, all);
      const Node *node = (m.i >= 0 && m.i < (int)all.size()) ? all[m.i].node : nullptr;
      String hint;
      if (s.noCase && m.kind == Mode::HOME) hint = "waiting for the OR Box";
      else if (s.menu->signedRec && m.kind == Mode::HOME) hint = "entries are refused";
      else if (!node) hint = "press: back";
      else if (node->kind == Node::ENTRY) hint = "press: open \xC2\xB7 hold: time";
      else if (node->kind == Node::ADJUST) hint = "press: set amount";
      else hint = "press: open";
      String title = "Menu";
      if (m.kind == Mode::LIST && !m.path.empty()) for (const Node &n : s.menu->home) if (n.id == m.path[0]) { sc.icon = n.icon; break; }
      if (m.kind == Mode::HOME) title = s.noCase ? "No active case" : s.menu->signedRec ? "Record signed" : "Menu";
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
      // A refused entry stays on the knob: the words come from its row, so they are the newest. A refused Result without such a row (the host set it) shows its own line.
      if (m.result == 2) for (const Done &d : s.done) if (d.seq == m.entrySeq && d.status == 3 && !d.undone) {
        noticeOf(d, s, sc.title, sc.value); sc.hint = "press: leave"; sc.hasValue = true; sc.ring = m.calm ? 0 : 3; return sc;
      }
      sc.title = m.result == 0 ? "Saved" : m.result == 1 ? "Queued" : "Not sent";
      sc.hint = m.result == 2 ? "press: leave" : "hold: undo";
      sc.value = m.result == 2 ? m.line : m.line + " at " + m.clock; sc.hasValue = true;
      if (m.result != 2) sc.buttons.push_back({"undo", m.arm ? String("Undo \xE2\x80\x94 sure?") : String("Undo")});
      sc.ring = m.result == 0 ? 1 : m.result == 1 ? 2 : m.calm ? 0 : 3;
      return sc;
    }
    case Mode::LAST: {
      std::vector<Item> all; itemsOf(s, all);
      std::vector<const Done *> rows = lastRows(s);
      const Done *row = m.i >= 0 && m.i < (int)rows.size() ? rows[m.i] : nullptr;
      sc.title = String("Last entries") + lookText(s);
      if (!all.empty()) sc.items = windowOf(all, m.i); else sc.items.push_back({0, "None yet", true});
      sc.selected = m.i;
      sc.hint = row && row->status == 3 ? "not sent \xC2\xB7 press: open" : row && row->hasStands ? "not undone \xC2\xB7 press: open" : row && row->status == 0 ? "waiting \xC2\xB7 press: choose" : "press: choose \xC2\xB7 hold: leave";
      return sc;
    }
    case Mode::CANCEL: {
      const Done *d = nullptr; for (const Done &x : s.done) if (x.seq == m.seq) { d = &x; break; }
      sc.title = "Cancel this entry?"; sc.hint = "press: cancel entry"; sc.value = d ? d->clock + " " + d->line : String(""); sc.hasValue = true;
      sc.buttons.push_back({"cancel", "Cancel entry"}); sc.buttons.push_back({"keep", "Back"}); return sc;
    }
    case Mode::HELD: {
      const Done *d = nullptr; for (const Done &x : s.done) if (x.seq == m.seq) { d = &x; break; }
      sc.title = "Not sent"; sc.hint = "press: back \xC2\xB7 hold: remove";
      if (d) sc.value = d->clock + " " + d->line + "\nReason: " + reasonOf(d->error) + (d->label.length() ? String("\nCase: ") + d->label : String(""));
      sc.hasValue = true;
      sc.buttons.push_back({"undo", m.arm ? String("Remove, sure?") : String("Remove")}); sc.buttons.push_back({"keep", "Back"});
      return sc;
    }
    case Mode::NOTICE:
      sc.title = m.text;
      if (m.hasBody) { sc.hint = "press: leave"; sc.value = m.body; sc.hasValue = true; sc.ring = m.calm ? 0 : 3; } else { sc.hint = ""; sc.ring = 2; }
      return sc;
  }
  return sc;
}

}  // namespace nav
