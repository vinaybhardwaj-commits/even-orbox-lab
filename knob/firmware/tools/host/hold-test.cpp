// Host test for knob/hold.h: what goes to the server next, and what an undo does.
#include "../../knob/hold.h"
#include "check.h"
using namespace hold;

typedef std::vector<uint32_t> V;
static bool is(Pick p, Kind k, uint32_t s) { return p.kind == k && (k == NONE || p.seq == s); }
static void fail(Book &b, uint32_t s, int n, uint32_t at) { for (int i = 0; i < n; i++) b.retried(s, at); }

int main() {
  {  // class A: cancels whose entry has left the queue, and entries that are not held
    Book b;
    check(is(b.next({}, {}, 0, false, false), NONE, 0), "nothing to send");
    check(is(b.next({5, 6}, {}, 0, false, false), ENTRY, 5), "the oldest entry");
    check(is(b.next({5, 6}, {9}, 0, false, false), UNDO, 9), "a cancel goes before the entries, however new it is");
    check(is(b.next({5, 6}, {9, 3}, 0, false, false), UNDO, 3), "the oldest cancel");
    check(is(b.next({5, 6}, {5}, 0, false, false), ENTRY, 5), "a cancel waits while its entry is in the queue");
    b.retried(3, 0);
    check(is(b.next({5, 6}, {3}, 0, false, false), ENTRY, 5), "fewest failed tries first: an untried entry before a cancel that failed once");
    b.retried(5, 0); b.retried(6, 0);
    check(is(b.next({5, 6}, {3}, 0, false, false), UNDO, 3), "equal tries: the cancel first");
    b.retried(3, 0);
    check(is(b.next({5, 6}, {3}, 0, false, false), ENTRY, 5), "equal tries of entries: the oldest");
    b.answered(3);
    check(is(b.next({5, 6}, {3}, 0, false, false), UNDO, 3), "any answer ends the count");
  }
  {  // ten failed tries: class C
    Book b;
    fail(b, 1, 9, 100);
    check(is(b.next({1}, {}, 100, true, false), ENTRY, 1), "9 failed tries: still class A");
    b.retried(1, 100);
    check(is(b.next({1}, {}, 100, true, false), NONE, 0), "the 10th: out of A and B");
    check(is(b.next({1}, {}, 100, true, true), NONE, 0), "and not before its minute ends");
    check(is(b.next({1}, {}, 100 + ASIDE_MS - 1, true, true), NONE, 0), "one ms early");
    check(is(b.next({1}, {}, 100 + ASIDE_MS, true, true), ENTRY, 1), "after a minute, from C");
    check(is(b.next({1}, {}, 100 + ASIDE_MS, true, false), NONE, 0), "never from A again while it has failed 10 times");
    b.retried(1, 100 + ASIDE_MS);
    check(is(b.next({1}, {}, 100 + ASIDE_MS + 1, true, true), NONE, 0), "another failure: another minute");
    fail(b, 2, 10, 50); fail(b, 3, 10, 200);
    check(is(b.next({2, 3}, {}, 100000, true, true), ENTRY, 2), "C: the one whose minute ended first");
    b.retried(2, 100000);
    check(is(b.next({2, 3}, {}, 200000, true, true), ENTRY, 3), "C: then the other");
    Book c; fail(c, 7, 10, 0);
    check(is(c.next({}, {7}, ASIDE_MS, false, true), UNDO, 7), "a cancel goes from C too");
    check(is(c.next({1}, {7}, ASIDE_MS, false, false), ENTRY, 1), "and does not hold up a new entry");
    c.later(4, 0);
    check(is(c.next({4}, {}, 10, false, false), NONE, 0), "an unreadable moment: passed over");
    check(is(c.next({4}, {}, ASIDE_MS, false, false), ENTRY, 4), "for one minute");
  }
  {  // class B: held entries, only with `late`
    Book b;
    b.hold(1, 0); b.hold(2, 0);
    check(is(b.next({1, 2}, {}, 0, true, false), NONE, 0), "held and not due");
    b.dueAll();
    check(is(b.next({1, 2}, {}, 0, false, false), NONE, 0), "due, but the gateway has not said `late`");
    check(is(b.next({1, 2}, {}, 0, false, true), NONE, 0), "nor from C");
    check(is(b.next({1, 2}, {}, 0, true, false), ENTRY, 1), "with `late`: the oldest");
    b.retried(1, 0);
    check(is(b.next({1, 2}, {}, 0, true, false), ENTRY, 2), "B: fewest failed tries first");
    check(is(b.next({1, 2, 3}, {}, 0, true, false), ENTRY, 3), "a new entry before any held one");
    fail(b, 2, 10, 0); fail(b, 1, 9, 0);
    check(is(b.next({1, 2}, {}, 1, true, false), NONE, 0), "held with 10 failures: not in B");
    check(is(b.next({1, 2}, {}, ASIDE_MS + 1, false, true), NONE, 0), "in C a held one still needs `late`");
    check(b.next({1, 2}, {}, ASIDE_MS + 1, true, true).kind == ENTRY, "in C with `late`");
    Book c; c.hold(1, 1000);
    check(is(c.next({1}, {}, 1000 + HELD_AGAIN_MS - 1, true, false), NONE, 0), "not due before 10 minutes");
    check(is(c.next({1}, {}, 1000 + HELD_AGAIN_MS, true, false), ENTRY, 1), "due after 10 minutes");
    c.hold(1, 2000);
    check(is(c.next({1}, {}, 2001, true, false), NONE, 0), "refused again: not due");
    c.due(1);
    check(is(c.next({1}, {}, 2001, true, false), ENTRY, 1), "due when a person opens it");
    c.markSent(1); c.refused(1, 3000);
    check(!c.wasSent(1) && c.isHeld(1), "a refusal: the server does not have it");
    c.never(1); c.dueAll();
    check(is(c.next({1}, {}, 4000, true, false), NONE, 0) && is(c.next({1}, {}, 4000, true, true), NONE, 0), "never sent");
    c.forget(1);
    check(!c.isHeld(1) && !c.isNever(1), "forgotten");
  }
  {  // millis() wraps at 2^32 (49.7 days)
    Book b; uint32_t t = 0xFFFFFF00u;
    fail(b, 1, 10, t);
    check(is(b.next({1}, {}, t + 1000, true, true), NONE, 0), "wrap: still in its minute");
    check(is(b.next({1}, {}, t + ASIDE_MS, true, true), ENTRY, 1), "wrap: the minute ends");
    Book c; c.hold(2, t);
    check(is(c.next({2}, {}, t + 1000, true, false), NONE, 0), "wrap: held, not due");
    check(is(c.next({2}, {}, t + HELD_AGAIN_MS, true, false), ENTRY, 2), "wrap: due after 10 minutes");
    Book d; fail(d, 3, 10, 0);
    check(is(d.next({3}, {}, 0x90000000u, true, true), ENTRY, 3), "a wait that ended 27 days ago has ended");
  }
  {  // what an undo does, all 32 cases
    bool ok = true;
    for (int k = 0; k < 32; k++) {
      bool never = k & 1, exists = k & 2, inFlight = k & 4, sent = k & 8, held = k & 16;
      UndoAct want = never ? DELETE_LOCAL : !exists ? (held && !sent ? DELETE_LOCAL : ASK_SERVER) : (inFlight || sent ? ASK_SERVER : DELETE_LOCAL);
      ok = ok && undoAct(never, exists, inFlight, sent, held) == want;
    }
    check(ok, "undo: all 32 cases");
    check(undoAct(false, true, false, true, false) == ASK_SERVER, "it may have been sent: the server is asked");
    check(undoAct(false, true, false, false, true) == DELETE_LOCAL, "refused and not sent since: deleted here");
  }
  return done("hold");
}
