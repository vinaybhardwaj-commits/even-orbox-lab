// The person, the notebook of what was pressed (the oracle), and the checks.
#pragma once
#include "model.h"
#include <set>

struct Press { uint32_t seq; std::string caseId, line, body; int off; int64_t made; bool confirmed = false, undone = false, undoOpen = false; int64_t undoneAt = 0; };
static std::vector<Press> presses;
static std::map<std::string, std::string> found;     // violation -> first detail
static int openedOther = 0, refusedDemo = 0;
static void violation(const std::string &k, const std::string &d) { if (!found.count(k)) { found[k] = d; say("!! " + k + ": " + d); } }
static Press *pressOf(uint32_t s) { for (size_t i = presses.size(); i-- > 0;) if (presses[i].seq == s) return &presses[i]; return nullptr; }
static uint32_t openUndo = 0; static size_t openPressAt = 0; static bool hasOpenPress = false;
static uint32_t decided = 0;    // the entry the person looked at when the hand started to move; 0: not checked

static nav::Effect simStep(nav::State &s, const nav::Input &in, int64_t now) {
  nav::Effect e = nav::step(s, in, now);
  if (e.kind == nav::Effect::STORE) {
    if (nav::demoStore(e)) { refusedDemo++; say("press on the practice menu"); }
    else {
      Press p; p.seq = e.seq; p.caseId = e.caseId.c_str(); p.line = e.line.c_str(); p.off = e.t_offset_min; p.made = T;
      JsonDocument d; deserializeJson(d, e.body); serializeJson(d, p.body);
      for (auto &x : presses) if (x.seq == p.seq && x.confirmed) violation("NUMBER USED TWICE", "number " + std::to_string(p.seq));
      presses.push_back(p); hasOpenPress = true; openPressAt = presses.size() - 1;
      say("PRESS stores " + std::to_string(e.seq) + " \"" + p.line + "\" in " + p.caseId + (p.off ? " (" + std::to_string(p.off) + " min ago)" : ""));
    }
  }
  if (e.kind == nav::Effect::UNDO) {
    openUndo = e.seq; say("UNDO of " + std::to_string(e.seq));
    if ((uint32_t)drawn.seq != openUndo) violation("ACTED ON ANOTHER ENTRY", "screen showed " + std::to_string(drawn.seq) + ", undo of " + std::to_string(openUndo));
    else if (decided && decided != openUndo) violation("ACTED ON ANOTHER ENTRY (reaction time)", "person looked at " + std::to_string(decided) + ", undo of " + std::to_string(openUndo));
  }
  return e;
}
#include "feed-cut.inc"

static void input(nav::Input::Type t, int a = 0, const char *str = "", uint32_t after = 150) {
  nav::Input in; in.type = t; in.s = str; if (t == nav::Input::TURN) in.dir = a; if (t == nav::Input::TAP) in.index = a;
  hasOpenPress = false; openUndo = 0;
  feed(in);                                     // may be cut: then the press or the undo stays "open" (the person never saw it take effect)
  if (hasOpenPress) presses[openPressAt].confirmed = true;
  if (openUndo) { Press *p = pressOf(openUndo); if (p) { p->undone = true; p->undoneAt = T; notUndoneShown.erase(openUndo); } }
  hasOpenPress = false; openUndo = 0;
  for (uint32_t k = 0; k < after; k += 50) iterate(50);
}
static const char *KIND[] = {"home", "list", "confirm", "offset", "result", "last", "cancel", "notice", "held"};
static bool goHome() {
  for (int k = 0; k < 14 && ns.mode.kind != nav::Mode::HOME; k++) switch (ns.mode.kind) {
    case nav::Mode::LIST: case nav::Mode::CONFIRM: input(nav::Input::SWIPE, 0, "right"); break;
    case nav::Mode::OFFSET: case nav::Mode::LAST: input(nav::Input::HOLD); break;
    default: input(nav::Input::TURN, 1);
  }
  return ns.mode.kind == nav::Mode::HOME;
}
static void doStore(int item, int off) {
  if (!goHome()) return;
  if (item < 3) { input(nav::Input::TAP, 0); if (ns.mode.kind != nav::Mode::LIST) return; input(nav::Input::TAP, item + 1); } else input(nav::Input::TAP, 1);
  if (ns.mode.kind != nav::Mode::CONFIRM) return;
  if (off > 0) { input(nav::Input::HOLD); if (ns.mode.kind != nav::Mode::OFFSET) return; for (int k = 0; k < off; k++) input(nav::Input::TURN, 1); if (ns.mode.kind != nav::Mode::OFFSET) return; }
  input(nav::Input::PRESS);
}
static void react(uint32_t ms) { for (uint32_t k = 0; k < ms; k += 50) iterate(50); }
static void doUndoResult(int how) {
  if (ns.mode.kind != nav::Mode::RESULT || ns.mode.result == 2) return;
  decided = (uint32_t)ns.mode.entrySeq; react(250);
  if (how == 0) input(nav::Input::HOLD); else { input(nav::Input::BUTTON, 0, "undo", 400); input(nav::Input::BUTTON, 0, "undo"); }
  decided = 0;
}
static bool toLast() { if (!goHome()) return false; input(nav::Input::TAP, 2); if (ns.mode.kind != nav::Mode::LIST) return false; input(nav::Input::TAP, 2); return ns.mode.kind == nav::Mode::LAST; }
static void doLastRow(int k, int how) {
  if (!toLast()) return;
  auto rows = nav::lastRows(ns); if (rows.empty()) return;
  int r = k % (int)rows.size(); uint32_t want = (uint32_t)rows[r]->seq;
  react(250); input(nav::Input::TAP, r);
  bool cancel = ns.mode.kind == nav::Mode::CANCEL, held = ns.mode.kind == nav::Mode::HELD;
  if (!cancel && !held) return;
  if ((uint32_t)ns.mode.seq != want) { openedOther++; input(nav::Input::TURN, 1); return; }   // a careful person reads the screen and goes back
  if (how == 2) return;
  if (how == 3) { input(nav::Input::TURN, 1); return; }
  decided = want; react(held && how == 0 ? 1000 : 250);
  if (how == 0) input(held ? nav::Input::HOLD : nav::Input::PRESS);
  else if (held) { input(nav::Input::BUTTON, 0, "undo", 400); input(nav::Input::BUTTON, 0, "undo"); }
  else input(nav::Input::BUTTON, 0, "cancel");
  decided = 0;
}

// ---- checks ----
/** The list on screen, the flash and the RAM book agree. "" when they do. */
static std::string agree() {
  std::set<uint32_t> files, held;
  for (auto &kv : flash.files) if (kv.first.compare(0, 3, "/q/") == 0) {
    uint32_t s = (uint32_t)atol(kv.first.c_str() + 3); files.insert(s);
    JsonDocument d; if (deserializeJson(d, kv.second)) return "file " + std::to_string(s) + " cannot be read";
    bool h = d["held"] | false; if (h) held.insert(s);
    const nav::Done *row = nullptr; for (auto &x : ns.done) if (x.seq == (int)s) { row = &x; break; }
    bool waits = net::undoWaits(s);
    if (!row) return "entry " + std::to_string(s) + " is on flash and has no row";
    if (row->undone != waits) return "entry " + std::to_string(s) + ": row undone=" + std::to_string(row->undone) + ", undo waits=" + std::to_string(waits);
    if (!waits && row->status != (h ? 3 : 0)) return "entry " + std::to_string(s) + ": row status " + std::to_string(row->status) + ", held on flash " + std::to_string(h);
    if (net::book.isHeld(s) != h) return "entry " + std::to_string(s) + ": book held " + std::to_string(net::book.isHeld(s)) + ", flash " + std::to_string(h);
    if (!row->undone && h) { bool seen = false; for (auto *x : nav::lastRows(ns)) if (x->seq == (int)s) seen = true; if (!seen) return "held entry " + std::to_string(s) + " is not in Last"; }
  }
  std::vector<uint32_t> v; Q.seqs(v);
  if (std::set<uint32_t>(v.begin(), v.end()) != files || v.size() != files.size() || !std::is_sorted(v.begin(), v.end())) return "RAM list of numbers differs from the flash";
  for (auto &x : ns.done) {
    if (!x.undone && x.status != 1 && !files.count((uint32_t)x.seq)) return "row " + std::to_string(x.seq) + " (status " + std::to_string(x.status) + ") has no file";
    if (x.undone && files.count((uint32_t)x.seq) && !net::undoWaits((uint32_t)x.seq)) return "row " + std::to_string(x.seq) + " is undone, its file is there and no undo waits";
  }
  for (auto &h : net::book.held_) if (!files.count(h.seq)) return "book holds " + std::to_string(h.seq) + ", no file";
  for (auto s : net::book.sent_) if (!files.count(s)) return "book.sent_ keeps " + std::to_string(s);
  for (auto s : net::book.never_) if (!files.count(s)) return "book.never_ keeps " + std::to_string(s);
  for (auto &a : net::book.aside_) if (!files.count(a.seq) && !net::undoWaits(a.seq)) violation("(weak) RAM: book.aside_ keeps a number that is gone", std::to_string(a.seq));
  std::vector<uint32_t> u; auto f = flash.files.find("/undo.json");
  if (f != flash.files.end()) { JsonDocument d; if (!deserializeJson(d, f->second)) for (JsonVariant x : d.as<JsonArray>()) u.push_back((uint32_t)x.as<unsigned long>()); }
  if (u != net::undoOps) return "undo.json differs from the undo list in RAM";
  return "";
}
/** What each press must have come to, once everything has settled. */
static void judgePresses(const char *when) {
  for (auto &p : presses) {
    if (!p.confirmed && &p != pressOf(p.seq)) continue;   // the power failed before its number was committed; a later press has the number
    std::string who = std::to_string(p.seq) + " \"" + p.line + "\" (" + when + ")";
    auto r = srv.rec.find(p.seq); bool stored = r != srv.rec.end(), stands = stored && !r->second.voided;
    bool onFlash = flash.files.count(Queue::path(p.seq).c_str());
    const nav::Done *row = nullptr; for (auto &x : ns.done) if (x.seq == (int)p.seq) { row = &x; break; }
    if (stored && (r->second.caseId != p.caseId || r->second.body != p.body || r->second.off != p.off || llabs(r->second.t + (int64_t)r->second.off * 60000 - p.made) > 3500))
      violation("STORED WITH ANOTHER CONTENT", who + " t off by " + std::to_string((long long)(r->second.t + (int64_t)r->second.off * 60000 - p.made)) + " ms, case " + r->second.caseId + " body " + r->second.body);
    if (p.confirmed && !p.undone && !p.undoOpen) {
      if (!stored && !onFlash) violation("VANISHED", who);
      if (!stored && onFlash && !(row && row->status == 3 && !row->undone)) violation("ON FLASH BUT NOT SHOWN AS HELD", who);
      if (row && row->status == 1 && !stored) violation("SHOWN AS SAVED, NOT STORED", who);
      if (stored && r->second.voided) violation("VOIDED WITHOUT AN UNDO", who);
      if (stored && onFlash) violation("STORED AND STILL ON THE KNOB", who);
    }
    if (p.undone) {
      if (stands) {
        int64_t shown = notUndoneShown.count(p.seq) ? notUndoneShown[p.seq] : 0;
        if (!notUndoneShown.count(p.seq) && srv.refusalDelivered.count(p.seq)) violation("(weak) UNDO REFUSED, POWER FAILED BEFORE IT WAS SHOWN", who);
        else if (!notUndoneShown.count(p.seq)) violation("UNDONE, STANDS IN THE RECORD, NOBODY TOLD", who);
        else if (shown < 1500) violation("(weak) UNDONE, STANDS, \"Not undone\" SHOWN LESS THAN 1.5 s", who + ", shown " + std::to_string((long long)shown) + " ms");
      } else if (onFlash) violation("UNDONE, STILL ON THE KNOB", who);
    }
  }
}
