// TEMPORARY navigation for hardware bring-up (Home / List / Confirm / Offset / Result).
// The rule-for-rule C++ port of nav.ts replaces this in the next stage. Pure logic: no I/O.
#pragma once
#include "menu.h"

enum InputKind { IN_TURN, IN_PRESS, IN_HOLD, IN_TAP, IN_TICK };

struct Effect {
  int kind = 0;  // 0 none, 1 store, 2 undo
  String body, line;
  int off = 0;
  uint32_t seq = 0;
};

struct View {
  String title, hint, big, sub;
  int rows = 0, sel = 0;
  String text[5];
  int abs[5] = {-1, -1, -1, -1, -1};
  bool bigMode = false;
  int fb = 0;  // 0 none, 1 saved(green), 2 queued(amber), 3 refused(red)
  String key() const {
    String k = title + "|" + hint + "|" + big + "|" + sub + "|" + rows + "|" + sel + "|" + bigMode + "|" + fb;
    for (int i = 0; i < rows; i++) k += "|" + text[i];
    return k;
  }
};

static String fmtNum(float v) {
  char b[24];
  if (v == (float)(long)v) snprintf(b, sizeof b, "%ld", (long)v);
  else snprintf(b, sizeof b, "%g", v);
  return String(b);
}

static String lineFor(const Node &n, int opt) {
  if (n.kind != Node::ADJUST) return n.line.length() ? n.line : n.label;
  String v = fmtNum(n.options[opt]);
  if (n.line_template.indexOf("{v}") >= 0) {
    String s = n.line_template;
    s.replace("{v}", v);
    return s;
  }
  return n.label + " " + v + " " + n.unit_label;
}

static String bodyFor(const Node &n, int opt) {
  if (n.kind != Node::ADJUST) return n.body;
  JsonDocument d;
  if (deserializeJson(d, n.body)) return n.body;
  float v = n.options[opt];
  JsonVariant tgt = d["entries"].is<JsonArray>() ? d["entries"][0].as<JsonVariant>() : d["entry"].as<JsonVariant>();
  if (v == (float)(long)v) tgt[n.field] = (long)v;
  else tgt[n.field] = v;
  String out;
  serializeJson(d, out);
  return out;
}

class Nav {
 public:
  enum St { HOME, LIST, CONFIRM, OFFSET, RESULT, STUB } st = HOME;
  const Menu *m = nullptr;
  const Node *list = nullptr;
  int idx = 0, homeIdx = 0;
  const Node *cnode = nullptr;
  int copt = 0;
  const Node *pnode = nullptr;
  int popt = -1, offIdx = 0;
  St offFrom = HOME;
  const Node *stub = nullptr;
  int rkind = 0;
  String rline, rnote;
  uint32_t rseq = 0, until = 0;
  String lastNote;

  void init(const Menu *mm) { m = mm; goHome(); }

  int itemCount() const { return list ? (int)list->children.size() + 1 : (int)m->home.size(); }
  const Node *itemNode(int i) const {
    if (list) return i == 0 ? nullptr : &list->children[i - 1];
    return &m->home[i];
  }
  String itemLabel(int i) const {
    const Node *n = itemNode(i);
    if (!n) return "< Back";
    String s = n->label;
    if (n->kind == Node::LIST) s += " >";
    return s;
  }
  void goHome() { st = HOME; list = nullptr; idx = homeIdx; }

  void onStored(bool ok, uint32_t seq, const String &line, uint32_t now) {
    st = RESULT;
    rkind = ok ? 2 : 3;  // this stage has no gateway: stored = queued (amber)
    rline = line;
    rseq = seq;
    rnote = ok ? "queued, clock not set" : "NOT STORED";
    until = now + 10000;
  }

  Effect step(InputKind in, int arg, uint32_t now) {
    Effect ef;
    if (st == RESULT) {
      if (in == IN_TICK) { if ((int32_t)(now - until) >= 0) goHome(); }
      else if (in == IN_HOLD) { ef.kind = 2; ef.seq = rseq; lastNote = "undo #" + String(rseq); goHome(); }
      else if (in == IN_TURN || in == IN_PRESS || in == IN_TAP) goHome();
      return ef;
    }
    if (st == STUB) {
      if (in != IN_TICK) goHome();
      return ef;
    }
    if (st == CONFIRM) {
      if (in == IN_TURN) {
        copt += arg;
        if (copt < 0) copt = 0;
        if (copt >= (int)cnode->options.size()) copt = cnode->options.size() - 1;
      } else if (in == IN_PRESS || in == IN_TAP) {
        ef = makeStore(*cnode, copt, 0);
      } else if (in == IN_HOLD) {
        pnode = cnode; popt = copt; offIdx = 0; offFrom = CONFIRM; st = OFFSET;
      }
      return ef;
    }
    if (st == OFFSET) {
      if (in == IN_TURN) {
        offIdx += arg;
        if (offIdx < 0) offIdx = 0;
        if (offIdx >= (int)m->offsets.size()) offIdx = m->offsets.size() - 1;
      } else if (in == IN_PRESS || in == IN_TAP) {
        ef = makeStore(*pnode, popt, m->offsets[offIdx]);
      } else if (in == IN_HOLD) {
        st = offFrom;
      }
      return ef;
    }
    // HOME or LIST
    int n = itemCount();
    if (in == IN_TURN) {
      idx = ((idx + arg) % n + n) % n;
    } else if (in == IN_TAP) {
      if (arg >= 0 && arg < n) { idx = arg; return pressItem(); }
    } else if (in == IN_PRESS) {
      return pressItem();
    } else if (in == IN_HOLD) {
      const Node *nd = itemNode(idx);
      if (nd && nd->kind == Node::ENTRY) { pnode = nd; popt = -1; offIdx = 0; offFrom = st; st = OFFSET; }
    }
    if (st == HOME) homeIdx = idx;
    return ef;
  }

  void view(View &v) const {
    v = View();
    v.title = m->caseLabel;
    if (st == RESULT) {
      v.bigMode = true; v.fb = rkind; v.big = rline;
      v.sub = rnote + " #" + String(rseq);
      v.hint = "Hold: undo";
      return;
    }
    if (st == STUB) {
      v.bigMode = true; v.big = String(stub ? stub->label : "") + " screen";
      v.sub = "next stage"; v.hint = "any input: back";
      return;
    }
    if (st == CONFIRM) {
      v.rows = 3; v.sel = 1;
      for (int k = 0; k < 3; k++) {
        int o = copt + k - 1;
        v.text[k] = (o < 0 || o >= (int)cnode->options.size()) ? "" : lineFor(*cnode, o);
      }
      v.hint = "Turn: change  Press: store";
      return;
    }
    if (st == OFFSET) {
      v.rows = m->offsets.size() > 5 ? 5 : m->offsets.size(); v.sel = offIdx;
      for (int k = 0; k < v.rows; k++) {
        int o = m->offsets[k];
        v.text[k] = o == 0 ? String("Now") : String(o) + " min ago";
      }
      v.hint = "Pick time, press: store";
      return;
    }
    int n = itemCount();
    if (n <= 5) {
      v.rows = n; v.sel = idx;
      for (int k = 0; k < n; k++) { v.text[k] = itemLabel(k); v.abs[k] = k; }
    } else {
      v.rows = 5; v.sel = 2;
      for (int k = 0; k < 5; k++) { int a = ((idx + k - 2) % n + n) % n; v.text[k] = itemLabel(a); v.abs[k] = a; }
    }
    v.hint = list ? list->label : String(lastNote.length() ? lastNote : String("Turn / Press / Hold"));
  }

 private:
  Effect makeStore(const Node &nd, int opt, int off) {
    Effect ef;
    ef.kind = 1;
    ef.body = bodyFor(nd, opt < 0 ? 0 : opt);
    ef.line = lineFor(nd, opt < 0 ? 0 : opt);
    ef.off = off;
    return ef;
  }
  Effect pressItem() {
    Effect ef;
    const Node *nd = itemNode(idx);
    if (!nd) {  // Back
      list = nullptr; idx = homeIdx; st = HOME;
      return ef;
    }
    switch (nd->kind) {
      case Node::LIST:
        if (st == HOME) homeIdx = idx;
        list = nd; idx = nd->children.empty() ? 0 : 1; st = LIST; break;
      case Node::ENTRY: ef = makeStore(*nd, 0, 0); break;
      case Node::ADJUST: cnode = nd; copt = nd->index; st = CONFIRM; break;
      default: stub = nd; st = STUB; break;
    }
    return ef;
  }
};
