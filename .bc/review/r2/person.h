// Round 2. The person, the notebook of what was pressed (the oracle), and the checks.
#pragma once
#include "model.h"
#include <set>

struct Press { uint32_t seq; std::string caseId, line, body; int off; int64_t made; bool confirmed = false, undone = false, undoOpen = false; int64_t undoneAt = 0; int64_t clearAt = 0, sentAt = 0; };
static std::vector<Press> presses;
static std::map<std::string, std::string> found;     // violation -> first detail
static int openedOther = 0, refusedDemo = 0;
static int64_t worstWait = 0; static std::string worstWaitOf; static int64_t worstClock = 0;
static void violation(const std::string &k, const std::string &d) { if (!found.count(k)) { found[k] = d; say("!! " + k + ": " + d); } }
static Press *pressOf(uint32_t s) { for (size_t i = presses.size(); i-- > 0;) if (presses[i].seq == s) return &presses[i]; return nullptr; }
static uint32_t openUndo = 0; static size_t openPressAt = 0; static bool hasOpenPress = false;
static uint32_t decided = 0;    // the entry the person looked at when the hand started to move; 0: not checked

// ---- what is on the screen, and for how long ----
struct Drawn { int kind = 0, seq = 0, result = 0; bool body = false; std::vector<uint32_t> names; } static drawn;
static std::vector<uint32_t> noticeOf_;                          // the entries the open notice is about
static std::map<uint32_t, int64_t> namedMs, countedMs;           // per entry: how long a refusal of it (entry or cancel) was shown by name, or as one of n
static std::map<uint32_t, int64_t> namedCancelMs;                // the same for "Not undone" by name
static std::set<uint32_t> opened;                                // refused cancels a person opened (the effect `seen`)
static Drawn lookAt() {
  Drawn d; const nav::Mode &m = ns.mode; d.kind = m.kind; d.result = m.result; d.body = m.kind == nav::Mode::NOTICE && m.hasBody;
  d.seq = m.kind == nav::Mode::RESULT ? m.entrySeq : m.kind == nav::Mode::CANCEL || m.kind == nav::Mode::HELD ? m.seq : 0;
  if (d.body) d.names = noticeOf_;
  return d;
}
static int64_t lastOffset = 0; static bool lastSynced = false;
static void watchClock() {
  if (!net::synced) { lastSynced = false; return; }
  int64_t after = nowMs() - (T + readOff);
  if (lastSynced && net::offsetMs != lastOffset) {
    int64_t before = after - (net::offsetMs - lastOffset);
    if (llabs(after) > llabs(before) + 5 && llabs(after) > 1000) violation("CLOCK MOVED AWAY FROM THE TRUTH", "from " + std::to_string((long long)before) + " ms to " + std::to_string((long long)after) + " ms");
    worstClock = std::max<int64_t>(worstClock, llabs(after));
  }
  lastOffset = net::offsetMs; lastSynced = true;
}
/** How long a dose that could go has to wait for others that have failed at least once already. */
static bool inQueue(uint32_t s) { std::vector<uint32_t> v; Q.seqs(v); return std::binary_search(v.begin(), v.end(), s); }
static void watchWaits() {
  bool fresh = false; std::vector<uint32_t> v; Q.seqs(v);
  uint32_t freshSeq = 0; int freshOnes = 0;
  auto cand = [&](uint32_t s) { if (net::book.triesOf(s) == 0 && !net::book.isNever(s)) { fresh = true; freshOnes++; freshSeq = s; } };
  for (uint32_t s : v) if (!net::book.isHeld(s)) cand(s);
  for (auto &c : net::cancels) if (!c.refused && !std::binary_search(v.begin(), v.end(), c.seq)) cand(c.seq);
  for (auto &p : presses) if (p.confirmed && !p.sentAt) {
    auto f = srv.firstSent.find(p.seq); bool mine = net::out.kind == 'E' && net::out.seq == p.seq;
    if (f != srv.firstSent.end() || mine) { p.sentAt = T; if (T - p.clearAt > worstWait) { worstWait = T - p.clearAt; worstWaitOf = std::to_string(p.seq); } if (T - p.clearAt > 25000) violation("A NEW DOSE WAITED MORE THAN 25 s", std::to_string(p.seq) + " waited " + std::to_string((long long)(T - p.clearAt)) + " ms"); continue; }
    if (!net::welcomed || !sock.up || (fresh && !(freshOnes == 1 && freshSeq == p.seq)) || net::book.isHeld(p.seq)) p.clearAt = T;
    else if (T - p.clearAt > 300000 && inQueue(p.seq)) violation("A NEW DOSE WAITED MORE THAN 25 s", std::to_string(p.seq) + " waits since 5 min");
  }
}
static void (*eachLoop)() = nullptr;      // for classify.cpp
static void iterate(uint32_t dt) {
  T += dt; hostMillis = millisAtBoot + (uint32_t)(T - bootT);
  wsTaskStep();
  std::set<uint32_t> untold; for (auto &d : ns.done) if (nav::needsLook(d) && !d.told) untold.insert((uint32_t)d.seq);
  int before = ns.mode.kind;
  nav::Input t; t.type = nav::Input::TICK; nav::step(ns, t, nowMs());
  if (before == nav::Mode::HOME && ns.mode.kind == nav::Mode::NOTICE && ns.mode.hasBody) { noticeOf_.clear(); for (auto &d : ns.done) if (d.told && untold.count((uint32_t)d.seq)) noticeOf_.push_back((uint32_t)d.seq); say("Home tells: " + std::string(ns.mode.text.c_str())); }
  if (drawn.body) { for (uint32_t s : drawn.names) (drawn.names.size() == 1 ? namedMs : countedMs)[s] += dt; if (drawn.names.size() == 1) for (auto &d : ns.done) if (d.seq == (int)drawn.names[0] && d.status != 3) namedCancelMs[drawn.names[0]] += dt; }
  if ((drawn.kind == nav::Mode::RESULT && drawn.result == 2) || drawn.kind == nav::Mode::HELD) namedMs[(uint32_t)drawn.seq] += dt;
  drawn = lookAt();
  net::tick();
  watchClock(); watchWaits();
  cursor::Cur cc = cursor::fromNav(ns); (void)cc;
  if (eachLoop) eachLoop();
  serialText.clear();
}

static nav::Effect simStep(nav::State &s, const nav::Input &in, int64_t now) {
  nav::Effect e = nav::step(s, in, now);
  if (e.kind == nav::Effect::STORE) {
    if (nav::demoStore(e)) { refusedDemo++; say("press on the practice menu"); }
    else {
      Press p; p.seq = e.seq; p.caseId = e.caseId.c_str(); p.line = e.line.c_str(); p.off = e.t_offset_min; p.made = T; p.clearAt = T;
      JsonDocument d; deserializeJson(d, e.body); serializeJson(d, p.body);
      for (auto &x : presses) if (x.seq == p.seq && x.confirmed) violation("NUMBER USED TWICE", "number " + std::to_string(p.seq));
      presses.push_back(p); hasOpenPress = true; openPressAt = presses.size() - 1;
      say("PRESS stores " + std::to_string(e.seq) + " \"" + p.line + "\" in " + p.caseId + (p.off ? " (" + std::to_string(p.off) + " min ago)" : "") + (srv.activeCase == p.caseId ? "" : "   [active is " + (srv.activeCase.empty() ? std::string("none") : srv.activeCase) + "]"));
    }
  }
  if (e.kind == nav::Effect::SEEN) { noticeOf_ = {(uint32_t)e.seq}; opened.insert((uint32_t)e.seq); say("the person opens the refused cancel of " + std::to_string(e.seq)); }
  if (e.kind == nav::Effect::UNDO) {
    openUndo = e.seq; say("UNDO of " + std::to_string(e.seq));
    if ((uint32_t)drawn.seq != openUndo) violation("ACTED ON ANOTHER ENTRY", "screen showed " + std::to_string(drawn.seq) + ", undo of " + std::to_string(openUndo));
    else if (decided && decided != openUndo) violation("ACTED ON ANOTHER ENTRY (reaction time)", "person looked at " + std::to_string(decided) + ", undo of " + std::to_string(openUndo));
  }
  return e;
}
#include "feed-cut.inc"

static bool notKept() { return ns.mode.kind == nav::Mode::RESULT && ns.mode.result == 2 && ns.mode.line.startsWith("The knob could not keep it"); }
static void input(nav::Input::Type t, int a = 0, const char *str = "", uint32_t after = 150) {
  nav::Input in; in.type = t; in.s = str; if (t == nav::Input::TURN) in.dir = a; if (t == nav::Input::TAP) in.index = a;
  hasOpenPress = false; openUndo = 0;
  feed(in);                                     // may be cut: then the press or the undo stays "open" (the person never saw it take effect)
  if (hasOpenPress) { if (notKept()) presses.erase(presses.begin() + openPressAt); else presses[openPressAt].confirmed = true; }   // the screen said that it was not kept
  if (openUndo) { Press *p = pressOf(openUndo); if (p) { p->undone = true; p->undoneAt = T; namedCancelMs.erase(openUndo); opened.erase(openUndo); } }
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
  if (ns.mode.kind == nav::Mode::NOTICE) { react(how < 2 ? 2500 : 150); return; }   // a refused cancel: read it, or not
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
/** Newer firmware keeps a stored entry whose file cannot be deleted in Book::stored. */
template <class B> static auto isStoredOf(B &b, uint32_t s, int) -> decltype(b.isStored(s)) { return b.isStored(s); }
template <class B> static bool isStoredOf(B &, uint32_t, long) { return false; }
/** The list on screen, the flash and the RAM book agree. "" when they do. */
static std::string agree() {
  std::set<uint32_t> files, held;
  auto N = [](long long v) { return std::to_string(v); };
  for (auto &kv : flash.files) if (kv.first.compare(0, 3, "/q/") == 0) {
    uint32_t s = (uint32_t)atol(kv.first.c_str() + 3); files.insert(s);
    JsonDocument d; bool bad = (bool)deserializeJson(d, kv.second);
    bool h = bad || (d["held"] | false); if (h) held.insert(s);
    const nav::Done *row = nullptr; for (auto &x : ns.done) if (x.seq == (int)s) { row = &x; break; }
    bool waits = net::undoWaits(s);
    if (isStoredOf(net::book, s, 0)) { if (row && !row->undone && row->status != 1) return "stored entry " + N(s) + " (file stays): row status " + N(row->status); if (row && row->undone != waits) return "stored entry " + N(s) + " (file stays): row undone=" + N(row->undone) + ", cancel waits=" + N(waits); held.erase(s); continue; }
    if (!row) return "entry " + N(s) + " is on flash and has no row";
    if (row->undone != waits) return "entry " + N(s) + ": row undone=" + N(row->undone) + ", cancel waits=" + N(waits);
    if (!waits && row->status != (h ? 3 : 0)) return "entry " + N(s) + ": row status " + N(row->status) + ", held on flash " + N(h);
    if (net::book.isHeld(s) != h) return "entry " + N(s) + ": book held " + N(net::book.isHeld(s)) + ", flash " + N(h);
    if (!row->undone && h) { bool seen = false; for (auto *x : nav::lastRows(ns)) if (x->seq == (int)s) seen = true; if (!seen) return "held entry " + N(s) + " is not in Last"; }
  }
  std::vector<uint32_t> v; Q.seqs(v);
  if (std::set<uint32_t>(v.begin(), v.end()) != files || v.size() != files.size() || !std::is_sorted(v.begin(), v.end())) return "RAM list of numbers differs from the flash";
  int plain = 0;
  for (auto &x : ns.done) {
    if (!x.undone && x.status != 1 && !files.count((uint32_t)x.seq)) return "row " + N(x.seq) + " (status " + N(x.status) + ") has no file";
    if (x.undone && !net::undoWaits((uint32_t)x.seq)) return "row " + N(x.seq) + " is undone and no cancel waits";
    net::Cancel *c = net::findCancel((uint32_t)x.seq);
    if (x.hasStands && !(c && c->refused)) return "row " + N(x.seq) + " says it was not undone, the knob keeps no refused cancel";
    if (x.status == 1 && !x.undone && !x.hasStands) plain++;
  }
  if (plain > 61) return "more than 61 plain rows";
  for (auto &c : net::cancels) {
    const nav::Done *row = nullptr; for (auto &x : ns.done) if (x.seq == (int)c.seq) row = &x;
    if (!row) return "cancel of " + N(c.seq) + " has no row";
    if (c.refused ? !row->hasStands : !row->undone) return "cancel of " + N(c.seq) + (c.refused ? " was refused, its row does not say so" : " waits, its row is not undone");
  }
  for (auto &h : net::book.held_) if (!files.count(h.seq)) return "book holds " + N(h.seq) + ", no file";
  for (auto s : net::book.sent_) if (!files.count(s)) return "book.sent_ keeps " + N(s);
  for (auto s : net::book.never_) if (!files.count(s)) return "book.never_ keeps " + N(s);
  for (auto &a : net::book.aside_) if (!files.count(a.seq) && !net::undoWaits(a.seq)) violation("(weak) RAM: book.aside_ keeps a number that is gone", N(a.seq));
  if (!net::cancelsDirty) {
    std::map<uint32_t, bool> u, ram; auto f = flash.files.find("/undos.json");
    if (f != flash.files.end()) { JsonDocument d; if (deserializeJson(d, f->second)) return "undos.json cannot be read"; for (JsonObject x : d.as<JsonArray>()) u[x["seq"] | (uint32_t)0] = !x["no"].isNull(); }
    for (auto &c : net::cancels) ram[c.seq] = c.refused;
    if (u != ram) return "undos.json differs from the cancels in RAM";
  }
  return "";
}
/** Was the case active at the true moment of the press, or as near to it as the rule of the app allows (15 s; 3 s next to another case; 2 s more for the clock of the knob)? */
static bool activeAtPress(const Press &p) {
  int64_t otherFrom = -1, otherTo = -1;   // the other case that was active at the press
  for (auto &c : srv.cases) if (c.first != p.caseId) for (auto &i : c.second.active) if (p.made >= i.first && p.made < i.second) { otherFrom = i.first; otherTo = i.second; }
  for (auto &i : srv.cases[p.caseId].active) {
    if (p.made >= i.first && p.made < i.second) return true;
    if (p.made >= i.second && p.made - i.second <= 17000 && (otherFrom < 0 || p.made - otherFrom <= 5000)) return true;
    if (p.made < i.first && i.first - p.made <= 17000 && (otherTo < 0 || otherTo == FOREVER || otherTo - p.made <= 5000)) return true;
  }
  return false;
}
static bool clockStepped = false, slowNet = false;
/** What each press must have come to, once everything has settled. */
static void judgePresses(const char *when) {
  for (auto &r : srv.rec) if (!pressOf(r.first)) violation("STORED WITHOUT A PRESS OF ITS OWN (TWICE)", "number " + std::to_string(r.first) + " (" + when + ")");
  for (auto &p : presses) {
    if (!p.confirmed && &p != pressOf(p.seq)) continue;   // the power failed before its number was committed; a later press has the number
    std::string who = std::to_string(p.seq) + " \"" + p.line + "\" (" + when + ")";
    auto r = srv.rec.find(p.seq); bool stored = r != srv.rec.end(), stands = stored && !r->second.voided;
    bool onFlash = flash.files.count(Queue::path(p.seq).c_str());
    const nav::Done *row = nullptr; for (auto &x : ns.done) if (x.seq == (int)p.seq) { row = &x; break; }
    if (stored && (r->second.caseId != p.caseId || r->second.body != p.body || (srv.newGw && r->second.late && r->second.off != p.off)))
      violation("STORED WITH ANOTHER CONTENT", who + ", case " + r->second.caseId + " body " + r->second.body + " off " + std::to_string(r->second.off));
    if (stored && !clockStepped && llabs(r->second.t + (int64_t)p.off * 60000 - p.made) > (slowNet ? 13500 : 3500)) violation("STORED WITH A WRONG TIME", who + " off by " + std::to_string((long long)(r->second.t + (int64_t)p.off * 60000 - p.made)) + " ms");
    if (stored && !activeAtPress(p)) {
      if (r->second.late) violation(clockStepped ? "(after a clock step) IN A CASE THAT WAS NOT ACTIVE AT THE PRESS" : "IN A CASE THAT WAS NOT ACTIVE AT THE PRESS", who);
      else if (srv.refusedBefore.count(p.seq)) violation("A HELD ENTRY WAS STORED BY AN OLD APP IN A CASE THAT WAS NOT ACTIVE AT THE PRESS", who);
      else violation("(old app, first send) in a case that was not active at the press", who);
    }
    if (p.confirmed && !p.undone && !p.undoOpen) {
      if (!stored && !onFlash) violation("VANISHED", who);
      if (!stored && onFlash && !(row && row->status == 3 && !row->undone)) violation("ON FLASH BUT NOT SHOWN AS HELD", who);
      if (row && row->status == 1 && !stored) violation("SHOWN AS SAVED, NOT STORED", who);
      if (stored && r->second.voided) violation("VOIDED WITHOUT AN UNDO", who);
      if (stored && onFlash && net::late) violation(srv.refusedBefore.count(p.seq) ? "(weak) REFUSED, THEN STORED WITHOUT AN ANSWER: HELD UNTIL THE NEXT LINK" : "STORED AND STILL ON THE KNOB", who);
    }
    if (p.undone) {
      bool waits = net::undoWaits(p.seq);
      if (stands && !waits) {
        bool visible = row && row->hasStands && !row->undone; int64_t ms = namedCancelMs.count(p.seq) ? namedCancelMs[p.seq] : 0;
        if (!visible && ms < 1500) violation(opened.count(p.seq) || ms ? "(weak) CANCELLED, STANDS, SHOWN LESS THAN 1.5 s AND NOT IN LAST ANY MORE" : "CANCELLED, STANDS IN THE RECORD, NOBODY TOLD", who + ", shown " + std::to_string((long long)ms) + " ms");
      } else if (!stands && onFlash && !waits) violation("CANCELLED, STILL ON THE KNOB", who);
      if (!stands && row && row->hasStands) violation("(weak) SAYS \"NOT UNDONE\", BUT THE ENTRY DOES NOT STAND", who + ", reason: " + row->stands.c_str());
    }
  }
}
