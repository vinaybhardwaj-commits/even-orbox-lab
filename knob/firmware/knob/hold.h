// Which entry or cancel goes to the server next, and what an undo does (spec knob-late 3.3, fault F4). RAM only: no file is opened to make the choice.
// Pure C++, no Arduino headers (like wsq.h), so tools/host tests it. Time is a millis() value that wraps: a wait is a start time, compared by unsigned difference.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <algorithm>
#include <vector>

namespace hold {

static const uint32_t HELD_AGAIN_MS = 600000;  // a held entry is due again after 10 minutes
static const uint32_t ASIDE_MS = 60000;        // what has failed RETRY_LIMIT times in a row is tried once a minute
static const int RETRY_LIMIT = 10;              // failed tries: `retry`, no reply in 20 s, or an `error` frame

enum Kind { NONE = 0, ENTRY = 1, UNDO = 2 };
struct Pick { Kind kind; uint32_t seq; };

class Book {
  struct Held { uint32_t seq, since; bool due; };
  struct Aside { uint32_t seq; int tries; bool waiting; uint32_t since; };
  std::vector<Held> held_;
  std::vector<Aside> aside_;
  std::vector<uint32_t> never_, sent_, stored_;

  static bool in(const std::vector<uint32_t> &v, uint32_t s) { return std::find(v.begin(), v.end(), s) != v.end(); }
  static void drop(std::vector<uint32_t> &v, uint32_t s) { v.erase(std::remove(v.begin(), v.end(), s), v.end()); }
  Held *findHeld(uint32_t s) { for (auto &h : held_) if (h.seq == s) return &h; return nullptr; }
  Aside *findAside(uint32_t s) { for (auto &a : aside_) if (a.seq == s) return &a; return nullptr; }
  Aside &asideOf(uint32_t s) { Aside *a = findAside(s); if (a) return *a; aside_.push_back({s, 0, false, 0}); return aside_.back(); }
  int triesOf(uint32_t s) { Aside *a = findAside(s); return a ? a->tries : 0; }
  bool waits(uint32_t s, uint32_t now) {   // its minute is not over
    Aside *a = findAside(s);
    if (!a || !a->waiting) return false;
    if (now - a->since >= ASIDE_MS) a->waiting = false;
    return a->waiting;
  }

 public:
  /** A final refusal (or a held entry found in flash): kept, not due until something makes it due, and the retry count ends. */
  void hold(uint32_t s, uint32_t now) {
    answered(s);
    Held *h = findHeld(s);
    if (h) { h->since = now; h->due = false; }
    else held_.push_back({s, now, false});
  }
  /** A final refusal from the server: hold(), and the server certainly does not have it (markSent is cleared). */
  void refused(uint32_t s, uint32_t now) { hold(s, now); drop(sent_, s); }
  bool isHeld(uint32_t s) { return findHeld(s) != nullptr; }
  /** Never sent: time unknown, the demo menu, or not stored at all. */
  void never(uint32_t s) { if (!in(never_, s)) never_.push_back(s); }
  bool isNever(uint32_t s) const { return in(never_, s); }
  /** The server has stored it, and its file could not be deleted: not sent again from this power-on, and a cancel for it asks the server. */
  void stored(uint32_t s) { never(s); markSent(s); if (!in(stored_, s)) stored_.push_back(s); }
  bool isStored(uint32_t s) const { return in(stored_, s); }
  /** The file could not be used just now: look again in a minute. */
  void later(uint32_t s, uint32_t now) { Aside &a = asideOf(s); a.waiting = true; a.since = now; }
  /** An entry or a cancel (counted under its entry's number) got `retry`, no reply or an `error`. From the 10th in a row on, it goes once a minute. */
  void retried(uint32_t s, uint32_t now) {
    Aside &a = asideOf(s);
    if (a.tries < RETRY_LIMIT) a.tries++;
    if (a.tries >= RETRY_LIMIT) { a.waiting = true; a.since = now; }
  }
  int failedTries(uint32_t s) { return triesOf(s); }
  /** Any other answer ends the count. */
  void answered(uint32_t s) { for (size_t i = 0; i < aside_.size(); i++) if (aside_[i].seq == s) { aside_.erase(aside_.begin() + i); return; } }
  /** The entry is gone (stored, or removed). */
  void forget(uint32_t s) {
    answered(s); drop(never_, s); drop(sent_, s); drop(stored_, s);
    for (size_t i = 0; i < held_.size(); i++) if (held_[i].seq == s) { held_.erase(held_.begin() + i); return; }
  }
  /** After a welcome, and when the active case or its signed state changes. */
  void dueAll() { for (auto &h : held_) h.due = true; }
  /** A person opened the held screen of this entry. */
  void due(uint32_t s) { Held *h = findHeld(s); if (h) h->due = true; }
  /** The server may have it: handed to the socket since the last final refusal, or found in flash at boot (an earlier power-on may have sent it). */
  void markSent(uint32_t s) { if (!in(sent_, s)) sent_.push_back(s); }
  bool wasSent(uint32_t s) const { return in(sent_, s); }

  /** What to send now. `seqs`: the queued entries, ascending. `undos`: the cancels that wait to be sent. `late`: the gateway said `late` on this link.
   *  aside false: A, the cancels whose entry has left the queue and the entries that are not held, with fewer than 10 failed tries (the fewest tries first,
   *    then cancels before entries, then the oldest); else B, the held entries that are due, only with `late` (the fewest tries, then the oldest).
   *  aside true: C, what has 10 failed tries or more, once a minute each (the one whose minute ended first).
   *  The caller asks with false, sends the menu request when one is due, then asks with true. */
  Pick next(const std::vector<uint32_t> &seqs, const std::vector<uint32_t> &undos, uint32_t now, bool late, bool aside) {
    for (auto &h : held_) if (!h.due && now - h.since >= HELD_AGAIN_MS) h.due = true;
    Pick best = {NONE, 0};
    int bestTries = 0; uint32_t bestAge = 0;
    auto offer = [&](Kind k, uint32_t s) {
      int t = triesOf(s);
      if ((t >= RETRY_LIMIT) != aside || waits(s, now)) return;
      uint32_t age = aside ? now - findAside(s)->since : 0;
      bool better = best.kind == NONE ||
                    (aside ? age > bestAge || (age == bestAge && s < best.seq)
                           : t < bestTries || (t == bestTries && (k != best.kind ? k == UNDO : s < best.seq)));
      if (better) { best = {k, s}; bestTries = t; bestAge = age; }
    };
    for (uint32_t s : undos) if (!std::binary_search(seqs.begin(), seqs.end(), s) || in(never_, s)) offer(UNDO, s);   // an entry that is never sent gets no answer to wait for
    for (uint32_t s : seqs) if (!in(never_, s) && !findHeld(s)) offer(ENTRY, s);
    if (!aside && best.kind != NONE) return best;
    if (late) for (uint32_t s : seqs) { Held *h = findHeld(s); if (h && h->due && !in(never_, s)) offer(ENTRY, s); }
    return best;
  }
};

enum UndoAct { DELETE_LOCAL = 0, ASK_SERVER = 1 };
/** What an undo (or Remove) does. The knob deletes an entry by itself only when it is certain that the server does not have it.
 *  DELETE_LOCAL: delete the file, send nothing. ASK_SERVER: keep what there is, queue the undo; if the entry is still queued, its answer decides
 *  (refused: both are deleted; stored: the undo goes out).
 *  never: it is never sent (time unknown, demo, the flash write failed). exists: the entry file is there. inFlight: its request has no reply yet.
 *  mayHaveBeenSent: see Book::markSent. held: the server refused it (only matters when there is no file). */
static inline UndoAct undoAct(bool never, bool exists, bool inFlight, bool mayHaveBeenSent, bool held) {
  if (never) return DELETE_LOCAL;
  if (!exists) return held && !mayHaveBeenSent ? DELETE_LOCAL : ASK_SERVER;   // no file: the server stored it, or it could not be read
  return inFlight || mayHaveBeenSent ? ASK_SERVER : DELETE_LOCAL;
}

}  // namespace hold
