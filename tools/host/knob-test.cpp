// Host test for the lines of knob.ino that no other test runs (feed() and the state from flash in setup()), and for cursor.h under a refusal.
#include "harness.h"
#include "../../knob/cursor.h"

static std::string ist(int64_t ms) { int m = (int)(((ms / 60000) + 330) % 1440); char b[8]; snprintf(b, sizeof b, "%02d:%02d", m / 60, m % 60); return b; }

int main() {
  {  // feed(): the effect `undo`
    boot(); link(); uint32_t a = store(); run(500); ackOk(a); ns.mode = nav::Mode();
    uint32_t b = store();
    button("undo"); button("undo");
    check(entry(b) == "<none>", "Undo twice on the Result: feed() passes it to the queue");
    uint32_t c = store(); run(500); button("undo"); button("undo");
    check(net::undoWaits(c), "after it was sent: the cancel waits");
    (void)a;
  }
  {  // feed(): the held screen has just opened
    boot(); link(); uint32_t a = store(); run(500); ackNo(a); size_t n = sock.sent.size(); run(1000);
    ns.mode = nav::Mode(); ns.mode.kind = nav::Mode::LAST; ns.mode.i = 0; run(1000);
    check(sends("entry", a, n) == 0, "Last alone sends nothing");
    in(nav::Input::PRESS); run(1000);
    check(ns.mode.kind == nav::Mode::HELD && sends("entry", a, n) == 1, "opening the held screen tries the entry once more");
  }
  {  // setup(): the state from flash
    boot(); link(); int64_t at = wall; uint32_t a = store(); run(500); ackNo(a); uint32_t b = store(); run(500); ackOk(b); cancel(b);
    unlink(); uint32_t c = store(); restart();
    check(net::undoWaits(b), "the cancels are loaded");
    check(net::book.isHeld(a), "what is held is known");
    check(row(a) && row(c) && row(b) && row(b)->undone, "the rows are put back");
    check(row(a) && row(a)->clock == ist(at).c_str(), "the clock is India time");
    check((uint32_t)ns.seq >= c, "the numbers go on");
    check(ns.tzMin == 330, "nav counts in India time");
    link(); run(500);
    check(sends("undo", b) == 1, "and the cancel goes");
  }
  {  // feed(): the effect `seen`, after Home has told of a refused cancel
    boot(); link(); uint32_t a = store(); run(500); ackOk(a); cancel(a); run(1000); undoneNo(a, "record_signed");
    ns.mode = nav::Mode(); in(nav::Input::TICK);
    check(ns.mode.kind == nav::Mode::NOTICE && nav::screen(ns).title == "Not undone" && has(nav::screen(ns).value.c_str(), "Reason: record signed"), "a tick on Home tells it");
    check(cursor::fromNav(ns).screen == "home", "a notice is `home` for the mirror");
    ns.mode = nav::Mode(); ns.mode.kind = nav::Mode::LAST; in(nav::Input::PRESS);
    check(file("/undos.json") == "[]", "opening the row: feed() tells the host it was seen, and the cancel goes");
    restart();
    check(!row(a), "so it does not come back");
  }
  {  // the mirror
    boot(); link(); uint32_t a = store();
    check(cursor::fromNav(ns).screen == "saved", "a Result is `saved` for the mirror");
    run(500); ackNo(a);
    check(ns.mode.result == 2 && cursor::fromNav(ns).screen == "home", "a refused Result is `home`");
  }
  return done("knob");
}
