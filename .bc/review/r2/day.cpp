// Round 2, task 3: flash work per event with 0, 10 and 100 held entries, and a long run that measures what grows. usage: day
#include "actions.h"
#include <malloc.h>
#include <chrono>
static void start(bool real = true) { freshWorld(); bootRealMenu = real; bootOnce(); drawn = lookAt(); waitFor(4000); }
struct Work { long o, c; }; static Work w0;
static void mark() { w0 = {flash.opens, flash.changes}; }
static std::string work() { char b[60]; snprintf(b, sizeof b, "%ld/%ld", flash.opens - w0.o, flash.changes - w0.c); return b; }
template <class F> static std::string of(F f) { mark(); f(); return work(); }
static void until(std::function<bool()> f, int64_t ms = 60000) { for (int64_t e = T + ms; T < e && !f();) iterate(10); }
int main(int argc, char **argv) {
  std::map<std::string, std::vector<std::string>> t; std::vector<std::string> order;
  auto put = [&](const std::string &k, const std::string &v) { if (!t.count(k)) order.push_back(k); t[k].push_back(v); };
  for (int held : {0, 10, 100}) {
    start(); srv.cases["c1"].isSigned = true; for (int k = 0; k < held; k++) { goHome(); doStore(0, 0); until([&] { return net::book.isHeld((uint32_t)k + 1); }); }
    // keep them held: the server refuses every number up to `held`
    srv.poison = [held](uint32_t s) { return s <= (uint32_t)held ? (int)B_REFUSE : 0; }; srv.cases["c1"].isSigned = false; waitFor(400000);
    put("nothing to do, 29 s", of([] { waitFor(29000); }));
    goHome(); hasOpenPress = false;
    uint32_t n = 0; auto seqNow = [&] { return (uint32_t)ns.seq; };
    put("a press stores an entry", of([&] { { nav::Input i; i.type = nav::Input::TAP; i.index = 0; feed(i); i.index = 1; feed(i); i.type = nav::Input::PRESS; feed(i); } n = seqNow(); }));
    put("its ack ok", of([&] { until([&] { return !inQueue(n); }); }));
    waitFor(3000); { auto r = ns.mode.kind == nav::Mode::RESULT; (void)r; }
    put("undo of the stored entry (cancel written)", of([&] { nav::Input i; i.type = nav::Input::HOLD; feed(i); }));
    put("its `undone` ok", of([&] { until([&] { return net::cancels.empty(); }); }));
    goHome(); srv.poison = [held](uint32_t s) { return s <= (uint32_t)held ? (int)B_REFUSE : (int)B_REFUSE; };
    { nav::Input i; i.type = nav::Input::TAP; i.index = 0; feed(i); i.index = 1; feed(i); i.type = nav::Input::PRESS; feed(i); } n = seqNow();
    put("the first refusal of an entry", of([&] { until([&] { return net::book.isHeld(n); }); }));
    waitFor(1500); goHome(); toLast();
    put("a person opens a held row", of([&] { nav::Input i; i.type = nav::Input::PRESS; feed(i); }));
    put("the same refusal again", of([&] { long e = srv.refusedBefore[n]; until([&] { return srv.refusedBefore[n] > e; }); waitFor(200); }));
    put("Remove", of([&] { nav::Input i; i.type = nav::Input::HOLD; feed(i); }));
    goHome(); srv.poison = [held](uint32_t s) { return s <= (uint32_t)held ? (int)B_REFUSE : 0; };
    put("socket drops, welcome again, all held entries tried", of([&] { srv.dropNow = true; waitFor(held * 400 + 8000); }));
    { flash.cutAfter = -1; T += 5000; mark(); auto a = std::chrono::steady_clock::now(); bootOnce(); (void)a; drawn = lookAt(); put("power on, up to the first screen", work()); }
    put("first welcome", of([&] { until([&] { return net::welcomed; }); }));
  }
  printf("files opened to read / changes of the flash          0 held    10 held   100 held\n");
  for (auto &k : order) { printf("  %-50s", k.c_str()); for (auto &v : t[k]) printf("  %8s", v.c_str()); printf("\n"); }
  // cancels
  for (int n : {1, 10, 60}) {
    start(); sock.reachable = true; for (int k = 0; k < n; k++) { goHome(); doStore(0, 0); until([&] { return !inQueue((uint32_t)k + 1); }); iterate(50); input(nav::Input::HOLD); until([&] { return net::cancels.empty(); }); }
    start(); for (int k = 0; k < n; k++) { goHome(); doStore(0, 0); until([&] { return !inQueue((uint32_t)k + 1); }); }
    srv.cases["c1"].isSigned = true; goHome(); mark(); size_t before = net::cancels.size(); for (int k = 0; k < n; k++) { net::undoReq((uint32_t)k + 1); nav::markUndone(ns, k + 1); }
    printf("  %d cancels at once: %s, /undos.json %zu bytes\n", n, work().c_str(), flash.files["/undos.json"].size()); (void)before;
  }
  if (argc > 1) return 0;   // the table only
  // a long time without a restart: 40 presses an hour, a third undone, now and then no link, a signed record, retries
  start(false); std::mt19937 r(7); size_t mDone = 0, mAside = 0, mSent = 0, mNever = 0, mHeld = 0, mCancels = 0; struct mallinfo2 m1 = mallinfo2(); int64_t t0 = T; long pressesMade = 0; size_t atDay1 = 0;
  for (int hour = 0; hour < 24 * 52; hour++) {
    int per = hour < 72 ? 40 : 2;
    for (int k = 0; k < per; k++) {
      int x = (int)(r() % 100);
      if (x < 4) { sock.reachable = !sock.reachable; if (!sock.reachable) srv.dropNow = true; } if (x >= 4 && x < 8) srv.cases["c1"].isSigned = !srv.cases["c1"].isSigned; if (x >= 8 && x < 12) { srv.b.kind = B_RETRY + (int)(r() % 4); srv.b.left = 3; }
      doStore((int)(r() % 4), 0); pressesMade++; if (r() % 3 == 0) doUndoResult(0); if (r() % 9 == 0) doLastRow((int)(r() % 6), (int)(r() % 4));
      for (int64_t e = T + 3600000 / per; T < e;) iterate(hour < 72 ? 250 : 1000);
      mDone = std::max(mDone, ns.done.size()); mAside = std::max(mAside, net::book.aside_.size()); mSent = std::max(mSent, net::book.sent_.size()); mNever = std::max(mNever, net::book.never_.size()); mHeld = std::max(mHeld, net::book.held_.size()); mCancels = std::max(mCancels, net::cancels.size());
      std::string w = agree(); if (!w.empty()) { violation("LIST, FLASH AND BOOK DO NOT AGREE", w); }
    }
    if (presses.size() > 4000) presses.erase(presses.begin(), presses.begin() + 2000);
    if (hour == 71 || hour == 24 * 52 - 1) { printf("  after %d hours, %ld presses: rows %zu, cancels %zu, held %zu, aside %zu, sent %zu, never %zu (largest so far: rows %zu, cancels %zu, held %zu, aside %zu, sent %zu, never %zu); clock error %lld ms\n", hour + 1, pressesMade, ns.done.size(), net::cancels.size(), net::book.held_.size(), net::book.aside_.size(), net::book.sent_.size(), net::book.never_.size(), mDone, mCancels, mHeld, mAside, mSent, mNever, (long long)(nowMs() - S())); mDone = mAside = mSent = mNever = mHeld = mCancels = 0; }
  }
  sock.reachable = true; srv.cases["c1"].isSigned = false; std::string left = settle(30); printf("  settled: %s; rows %zu, cancels %zu, held %zu, aside %zu, sent %zu, never %zu, files %zu\n", left.empty() ? "yes" : left.c_str(), ns.done.size(), net::cancels.size(), net::book.held_.size(), net::book.aside_.size(), net::book.sent_.size(), net::book.never_.size(), flash.files.size());
  for (auto &f : found) printf("  FOUND %s: %s\n", f.first.c_str(), f.second.c_str());
  (void)m1; (void)t0; (void)atDay1;
}
