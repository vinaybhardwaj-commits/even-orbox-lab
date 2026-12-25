// K1: the knob's nav state as a cursor::Cur (ids exactly as in the received menu). Pure; no I/O.
#pragma once
#include "nav.h"
#include "cursor_core.h"

namespace cursor {

static inline std::string S(const String &s) { return std::string(s.c_str()); }
static inline std::string idOf(const Node &n) { return S(n.id); }   // menu ids only: the Case and Last rows have none, so their item is null
/** The section the Home cursor last entered (any screen except no_case carries a section). */
static inline void curSection(Cur &c, const nav::State &s) {
  if (s.menu->home.empty()) return;
  int k = s.sec >= 0 && s.sec < (int)s.menu->home.size() ? s.sec : 0;
  c.hasSection = true; c.section = idOf(s.menu->home[k]);
}

static inline void fill(Cur &c, const nav::State &s, const nav::Mode &m, const String &itemId) {   // path, section, item, value, unit of a list or confirm position
  for (const String &p : m.path) c.path.push_back(S(p));
  if (!m.path.empty()) { c.hasSection = true; c.section = S(m.path[0]); }
  if (itemId.length()) { c.hasItem = true; c.item = S(itemId); }
  if (m.kind == nav::Mode::CONFIRM && !m.gone) {
    const Node *n = nav::heldNode(s, m);
    if (n && n->kind == Node::ADJUST && m.option >= 0 && m.option < (int)n->options.size()) {
      c.hasValue = true; c.value = (n->exact.size() == n->options.size()) ? n->exact[m.option] : n->options[m.option];   // exactly the number in the menu
      if (n->unit_label.length()) { c.hasUnit = true; c.unit = S(n->unit_label); }
    }
  }
}

static inline Cur fromNav(const nav::State &s) {
  Cur c; const nav::Mode &m = s.mode;
  if (s.noCase) { c.screen = "no_case"; return c; }   // as cursorOf(): no case, no section, on every screen
  switch (m.kind) {
    case nav::Mode::HOME:
      c.screen = "home";
      if (m.i >= 0 && m.i < (int)s.menu->home.size()) { c.hasSection = true; c.section = idOf(s.menu->home[m.i]); }   // the section the cursor is on
      break;
    case nav::Mode::LIST: {
      c.screen = "list";
      std::vector<nav::Item> all; nav::itemsOf(s, all);
      String id; if (m.i >= 0 && m.i < (int)all.size() && all[m.i].node) id = idOf(*all[m.i].node).c_str();
      fill(c, s, m, id);
      break;
    }
    case nav::Mode::CONFIRM:
      c.screen = "confirm"; fill(c, s, m, m.id); c.offsetMin = m.offsetMin;
      break;
    case nav::Mode::OFFSET: {
      c.screen = "offset";
      if (m.back) {
        const nav::Mode &b = *m.back;
        if (b.kind == nav::Mode::CONFIRM) fill(c, s, b, b.id);
        else { nav::Mode b2 = b; if (m.hasSrc) b2.path = m.srcPath; fill(c, s, b2, m.srcId); }
      }
      c.offsetMin = (m.i >= 0 && m.i < (int)s.menu->offsets.size()) ? s.menu->offsets[m.i] : 0;
      break;
    }
    case nav::Mode::RESULT: c.screen = m.result == 2 ? "home" : "saved"; curSection(c, s); break;   // a refused Result is not "saved"
    case nav::Mode::LAST: case nav::Mode::CANCEL: case nav::Mode::HELD: {   // the Case section's "Last entries" list
      c.screen = "list"; String sec = nav::caseSection(*s.menu);
      if (sec.length()) { c.hasSection = true; c.section = S(sec); c.path.push_back(S(sec)); }
      break;
    }
    case nav::Mode::NOTICE: c.screen = "home"; curSection(c, s); break;
  }
  return c;
}

}  // namespace cursor
