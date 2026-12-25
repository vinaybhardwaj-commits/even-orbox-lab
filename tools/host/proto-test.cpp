// Host test for knob/net.h: the protocol, the flash and what a restart finds (spec knob-late 3.3 and 3.4).
#include "harness.h"

int main() {
  {  // the entry message: the time of the event and how far back the person set it
    boot(); link(); gateway = allOk;
    int64_t at = wall; uint32_t a = store(); run(1000);
    auto m = sent(); Sent e{}; for (auto &x : m) if (x.type == "entry" && x.seq == a) e = x;
    check(e.off == 0 && e.t == net::isoOf(at).c_str(), "an entry: off 0, t is the press");
    gateway = nullptr; size_t n = sock.sent.size(); at = wall; uint32_t b = storeEarlier(); run(1000);
    Sent f{}; for (auto &x : sent(n)) if (x.type == "entry" && x.seq == b) f = x;
    check(f.off == 10 && f.t == net::isoOf(at - 600000).c_str(), "set 10 minutes back: off 10, t is the press less 10 minutes");
  }
  {  // a press before the first welcome
    boot();
    int64_t at = wall; uint32_t a = store(), b = storeEarlier();
    check(!has(entry(a), "\"t_ms\"") && !has(entry(b), "\"t_ms\""), "no time yet: none is written, with or without an offset");
    check(row(a)->clock == "--:--" && ns.mode.clock == "--:--", "the clock shows --:--");
    pass(5000); link(); run(1000); ackOk(a); run(1000);
    auto m = sent(); Sent e{}, f{}; for (auto &x : m) { if (x.type == "entry" && x.seq == a) e = x; if (x.type == "entry" && x.seq == b) f = x; }
    check(e.t == net::isoOf(at).c_str(), "after the welcome: the time of the press");
    check(f.t == net::isoOf(at - 600000).c_str(), "after the welcome: the press less the offset");
    check(row(a)->clock != "--:--", "and the row gets its clock");
  }
  {  // the number counter
    boot(); link(); gateway = allOk;
    size_t j = flash.journal.size(); uint32_t a = store();
    int nv = -1, fi = -1;
    for (size_t k = j; k < flash.journal.size(); k++) { if (flash.journal[k] == "nvs knobq/seq" && nv < 0) nv = (int)k; if (has(flash.journal[k], "rename /q.tmp /q/") && fi < 0) fi = (int)k; }
    check(nv >= 0 && fi > nv, "the counter is written before the entry file");
    run(1000);
    check(entry(a) == "<none>", "stored: the file goes");
    restart(); link();
    check(store() > a, "after a restart the next number is higher than one already stored");
    boot(); uint32_t b = store(), c = store(); link(); run(100); ackOk(b); run(1000); ackOk(c); cancel(c);
    nvs.m["knobq/seq"] = "0"; restart();
    check(Q.seq() >= c, "a counter behind the flash is raised to the highest number there (a cancel)");
    boot(); c = store(); nvs.m["knobq/seq"] = "0"; restart();
    check(Q.seq() >= c && (uint32_t)ns.seq >= c, "the same for an entry");
  }
  {  // stored
    boot(); link(); uint32_t a = store(); run(500); ackOk(a);
    check(entry(a) == "<none>" && !net::book.wasSent(a) && !net::book.isHeld(a) && net::book.failedTries(a) == 0, "ok: nothing of the entry is left, in flash or in the book");
    check(row(a)->status == 1, "ok: the row is saved");
  }
  {  // retry: 3 seconds
    boot(); link(); uint32_t a = store(); run(500);
    size_t n = sock.sent.size(); ackRetry(a); run(2900);
    check(sock.sent.size() == n, "after a retry nothing is sent for 3 s, not even a menu request");
    run(500);
    check(sends("entry", a, n) == 1, "then it goes again");
  }
  {  // a final refusal
    boot(); link(); uint32_t a = store(); run(500); flashes.clear(); ackNo(a);
    check(has(entry(a), "\"held\":true") && has(entry(a), "\"why\":\"case_closed\""), "refused: the file stays, held, with the word");
    check(row(a)->status == 3 && flashes == std::vector<int>{3}, "refused: the row is held, one red ring");
    check(count(file("/log.txt"), "refused, held") == 1, "refused: one log line");
    size_t n = sock.sent.size(); run(5000);
    check(sends("entry", a, n) == 0, "not sent again by itself");
    welcome(); menuFrame(); long before = flash.changes; run(1000);
    check(sends("entry", a, n) == 1, "sent again after a welcome");
    before = flash.changes; flashes.clear(); ackNo(a);
    check(flash.changes == before && flashes.empty() && count(file("/log.txt"), "refused, held") == 1, "refused again: no write, no ring, no line");
    n = sock.sent.size(); run(599000);
    check(sends("entry", a, n) == 0, "not before 10 minutes");
    run(3000);
    check(sends("entry", a, n) == 1, "after 10 minutes");
    ackNo(a); n = sock.sent.size(); menuFrame("c2"); run(1000);
    check(sends("entry", a, n) == 1, "the active case changes: sent again");
    ackNo(a); n = sock.sent.size(); menuFrame("c2", true, true); run(1000);
    check(sends("entry", a, n) == 1, "the signed state changes: sent again");
    ackNo(a); ackOk(a);
    check(entry(a) == "<none>" && !net::book.isHeld(a), "stored after all: gone");
  }
  {  // the word `late` beside `menu`, not the one the app puts inside the menu object
    boot(); link(); run(500);
    std::string m = menuJson("c1"); m.insert(1, "\"late\":true,");
    frame("{\"type\":\"menu\",\"menu\":" + m + "}");
    check(!net::late, "`late` inside the menu object does not count");
  }
  {  // without the word `late` a held entry stays where it is
    boot(); link(false); uint32_t a = store(); run(500); ackNo(a);
    size_t n = sock.sent.size(); welcome(); menuFrame("c1", false); run(700000);
    check(sends("entry", a, n) == 0, "no `late`: not sent after a welcome, nor after 10 minutes");
    uint32_t b = store(); n = sock.sent.size(); run(1000);
    check(sends("entry", b, n) == 1, "a new entry is sent without `late`");
    ackOk(b); menuFrame("c1", true); n = sock.sent.size(); run(1000);
    check(sends("entry", a, n) == 1, "with `late` it goes");
    ackNo(a); unlink();
    check(!net::late, "`late` ends with the link");
    gwMenus = false; net::linkUp = true; welcome(); n = sock.sent.size(); run(5000);
    check(sends("entry", a, n) == 0, "new link, no menu yet: not sent");
  }
  {  // a socket that takes nothing
    boot(); link(); run(500); sock.refuses = true; uint32_t a = store(); run(60000);
    check(net::out.kind == 0 && net::book.failedTries(a) == 0 && !net::book.wasSent(a), "a frame the socket refuses: nothing waits, no try, not sent");
    size_t n = sock.sent.size(); cancel(a); sock.refuses = false; run(2000);
    check(entry(a) == "<none>" && sends("undo", a, n) == 0, "so an undo deletes it here");
    sock.refuses = true; net::needMenu = true; run(1000); sock.refuses = false; n = sock.sent.size(); run(1000);
    check(sent(n).size() == 1 && sent(n)[0].type == "menu", "a menu request the socket refused is asked again");
  }
  {  // no reply and error frames count as tries
    boot(); link(); uint32_t a = store(); run(500); run(21000);
    check(net::book.failedTries(a) >= 1, "no reply in 20 s counts");
    boot(); link(); a = store(); run(500);
    frame("{\"type\":\"error\",\"error\":\"x\"}");
    check(net::book.failedTries(a) == 1 && net::out.kind == 0, "an error frame counts");
  }
  {  // entries that fail never hold up a new dose
    boot(); link();
    std::vector<uint32_t> silent, again;
    for (int i = 0; i < 4; i++) silent.push_back(store());
    for (int i = 0; i < 19; i++) again.push_back(store());
    gateway = [&](JsonDocument &d) {
      if (std::string(d["type"] | "") != "entry") return;
      uint32_t s = d["seq"];
      if (std::find(again.begin(), again.end(), s) != again.end()) ackRetry(s);
      else if (std::find(silent.begin(), silent.end(), s) == silent.end()) ackOk(s);
    };
    run(200000);   // each of the 23 has failed at least once: before that, "oldest first" among the untried applies (3.3)
    bool quick = true; uint32_t worst = 0;
    for (int k = 0; k < 40; k++) {
      run(k < 20 ? 7300 : 191300);
      uint32_t s = store(); uint32_t took = 0; size_t n = sock.sent.size();
      while (took < 60000 && !sends("entry", s, n)) { run(100); took += 100; }
      worst = std::max(worst, took); quick = quick && took <= 25000;
      run(500);
    }
    check(quick, "4 entries without a reply and 19 with only `retry`: a new dose goes out within 25 s (worst " + num(worst) + " ms)");
    size_t n = sock.sent.size(); run(600000);
    check(sends("entry", again[18], n) >= 1 && sends("entry", silent[3], n) >= 1, "and the failing ones are still tried");
    check(net::book.failedTries(again[0]) == 10, "from class C");
  }
  {  // the menu request goes before what has failed 10 times
    boot(); link(); uint32_t a = store(); run(500);
    for (int i = 0; i < 10; i++) { net::out.kind = 0; net::book.retried(a, millis()); }
    pass(61000); net::needMenu = true; size_t n = sock.sent.size(); run(1000);
    check(sent(n).size() == 2 && sent(n)[0].type == "menu" && sent(n)[1].seq == a, "a due menu request goes before class C, then class C");
  }
  {  // a cancel is not behind a long queue
    boot(); link(); uint32_t a = store(); run(500); ackOk(a); unlink();
    for (int i = 0; i < 40; i++) store();
    cancel(a); size_t n = sock.sent.size(); link(); run(1000);
    Sent first{}; for (auto &m : sent(n)) if (m.type != "menu") { first = m; break; }
    check(first.type == "undo" && first.seq == a, "with 40 entries waiting the cancel goes next");
  }
  {  // a cancel: the file, the answer yes
    boot(); link(); uint32_t a = store(); run(500); ackOk(a); cancel(a);
    std::string f = file("/undos.json");
    check(has(f, "\"seq\":" + num(a)) && has(f, "\"caseId\":\"c1\"") && has(f, "\"label\":\"OT 3 c1\"") && has(f, "\"line\":\"") && has(f, "\"clock\":\"") && !has(f, "\"no\""),
          "a cancel is kept with what the screen needs");
    size_t n = sock.sent.size(); run(1000);
    check(sends("undo", a, n) == 1, "it is sent");
    undoneOk(a);
    check(file("/undos.json") == "[]" && !net::undoWaits(a), "done: it leaves the file");
    restart();
    check(!row(a), "and nothing of it comes back");
  }
  {  // a cancel the server refuses
    boot(); link(); uint32_t a = store(); run(500); ackOk(a); cancel(a); run(1000); flashes.clear(); ns.mode = nav::Mode();
    undoneNo(a);
    check(has(file("/undos.json"), "\"no\":\"case_closed\""), "refused: kept in the file with the word");
    check(ns.mode.kind == nav::Mode::HOME && row(a) && row(a)->hasStands && row(a)->stands == "case closed", "nav is told: the row stands, and no screen changes");
    check(row(a) && !row(a)->undone, "its row is back");
    check(flashes == std::vector<int>{3} && has(file("/log.txt"), "undo refused"), "red ring and log line");
    size_t n = sock.sent.size(); run(5000);
    check(sends("undo", a, n) == 0, "not sent again");
    restart();
    check(row(a) && !row(a)->undone && row(a)->line.length() && row(a)->hasStands && row(a)->stands == "case closed" && !row(a)->told, "after a restart the row is there, not undone, standing and not told");
    net::seen(a);
    check(file("/undos.json") == "[]", "shown: it leaves the file");
    restart();
    check(!row(a), "and is gone after the next restart");
    boot(); link(); a = store(); run(500); ackOk(a); cancel(a); undoneNo(a, "");
    check(has(file("/undos.json"), "\"no\":\"\""), "an empty reason is still a refusal");
    restart();
    check(row(a) && !row(a)->undone && row(a)->hasStands && row(a)->stands == "refused", "also after a restart");
    cancel(a);
    check(net::undoWaits(a) && !has(file("/undos.json"), "\"no\""), "cancelled again: it waits again");
    net::seen(a);
    check(net::undoWaits(a), "`seen` does not drop a cancel that waits");
  }
  {  // a cancel before the answer
    boot(); link(); uint32_t a = store(); run(500); cancel(a);
    check(entry(a) != "<none>" && net::undoWaits(a), "sent but unanswered: the entry is kept and the cancel waits");
    flashes.clear(); ackNo(a);
    check(entry(a) == "<none>" && file("/undos.json") == "[]" && flashes.empty() && !has(file("/log.txt"), "refused, held"), "refused after the undo: both go, nothing is shown");
    boot(); link(); a = store(); run(500); cancel(a); ackOk(a); size_t n = sock.sent.size(); run(1000);
    check(sends("undo", a, n) == 1, "stored after the undo: the cancel goes out");
  }
  {  // cancels survive a power cut at every change
    bool survived = true, whole = true; int cuts = 0;
    for (int k = 0; k < 40; k++) {
      boot(); link(); uint32_t a = store(), b = store(); run(500); ackOk(a); run(500); ackOk(b); unlink();
      long start = flash.changes; flash.powerAt = start + k;
      cancel(a); bool aSaved = !net::cancelsDirty; cancel(b); bool bSaved = !net::cancelsDirty;
      bool cut = flash.changes >= flash.powerAt;
      std::string f = file("/undos.json");
      whole = whole && (f == "<none>" || (f.size() > 2 && f.front() == '[' && f.back() == ']'));
      restart(); link(); gateway = allOk; run(5000);
      if (aSaved) survived = survived && sends("undo", a) == 1;
      if (bSaved) survived = survived && sends("undo", b) == 1;
      if (cut) cuts++;
      if (!cut) break;
    }
    check(cuts >= 6 && whole && survived, "a cut at any change while two cancels are written: the file is whole, and each one written reaches the server");
    survived = true; cuts = 0;
    for (int k = 0; k < 40; k++) {   // the cut while the answer to the first rewrites the file
      boot(); link(); uint32_t a = store(), b = store(); run(500); ackOk(a); run(500); ackOk(b); cancel(a); cancel(b); run(500);
      flash.powerAt = flash.changes + k;
      undoneNo(a);
      bool cut = flash.changes >= flash.powerAt;
      restart(); link(); gateway = allOk; run(8000);
      survived = survived && sends("undo", b) == 1 && (sends("undo", a) == 1 || (row(a) && !row(a)->undone));
      if (!cut) break;
      cuts++;
    }
    check(cuts >= 3 && survived, "a cut while an answer rewrites the file: the other cancel is sent, the answered one is sent again or shown");
  }
  {  // the file of the cancels cannot be written
    boot(); link(); uint32_t a = store(); run(500); ackOk(a); flash.full = true; cancel(a);
    check(net::cancelsDirty && file("/undos.json") == "<none>", "full flash: not written, and known");
    net::mode = net::OFF; pass(4000); net::tick();
    check(net::cancelsDirty, "not before 5 s");
    flash.full = false; pass(1100); net::tick();
    check(!net::cancelsDirty && has(file("/undos.json"), "\"seq\":" + num(a)), "tried again after 5 s");
  }
  {  // the older /undo.json
    boot(); flash.files["/undo.json"] = "[4,9]"; restart();
    check(net::undoWaits(4) && net::undoWaits(9) && has(file("/undos.json"), "\"An entry\"") && has(file("/undos.json"), "--:--"), "imported: An entry, --:--");
    check(file("/undo.json") == "<none>", "and the old file moved away");
    check(Q.seq() >= 9, "their numbers count for the counter");
    boot(); flash.files["/undo.json"] = "[4]"; flash.full = true; restart();
    check(net::undoWaits(4) && file("/undo.json") == "[4]", "the new file cannot be written: the old one stays");
    flash.full = false; net::mode = net::OFF; pass(5100); net::tick();
    check(file("/undo.json") == "<none>" && has(file("/undos.json"), "\"seq\":4"), "moved only once the new one is safe");
    bool kept = true;
    for (int k = 0; k < 8; k++) {
      boot(); flash.files["/undo.json"] = "[4]"; flash.powerAt = flash.changes + k + 2; restart();   // +2: Queue::begin
      flash.powerAt = -1; restart();
      kept = kept && net::undoWaits(4);
    }
    check(kept, "a cut at any change of the import: the cancel is not lost");
  }
  {  // the practice menu
    boot(); restart(FIXTURE_JSON);
    if (!ns.menu->demo) check(false, "the fixture is the practice menu");
    uint32_t a = store();
    check(Q.length() == 0 && ns.done.empty() && ns.mode.result == 2 && ns.mode.line == "No link yet. Nothing was stored." && flashes == std::vector<int>{3}, "practice menu: refused on the screen, nothing kept");
    (void)a;
    boot(); Q.push(3, "demo:x", "{}", "Practice", 0, millis(), wall); restart(); link(); run(5000);
    check(sends("entry", 3) == 0, "a practice entry found in flash is never sent");
  }
  {  // the flash or the counter fails
    for (int kind = 0; kind < 2; kind++) {
      boot(); link(); run(500);
      if (kind == 0) flash.full = true; else nvs.failPut = true;
      size_t n = sock.sent.size(); flashes.clear(); uint32_t a = store(); run(2000);
      std::string what = kind == 0 ? "full flash: " : "counter not written: ";
      check(!row(a) && entry(a) == "<none>" && sends("entry", a, n) == 0, what + "no row, no file, nothing sent");
      check(ns.mode.kind == nav::Mode::RESULT && ns.mode.result == 2 && ns.mode.line == "The knob could not keep it. Enter it again.", what + "the Result says it");
      check(nav::screen(ns).value == ns.mode.line && !flashes.empty() && flashes.back() == 3, what + "not `Kept`, red ring");
    }
  }
  {  // a file that cannot be deleted
    boot(); uint32_t a = store(); flash.unremovable = Queue::path(a).c_str(); cancel(a);
    check(net::undoWaits(a) && entry(a) != "<none>" && Q.length() == 1, "undone but not deletable: the cancel is queued, the entry stays listed");
    link(); run(500); flash.unremovable = ""; ackOk(a); size_t n = sock.sent.size(); run(1000);
    check(sends("undo", a, n) == 1, "so it cannot come back: stored, then cancelled");
  }
  {  // entries from an earlier power-on without a time
    boot(); uint32_t a = store(); restart();
    check(has(entry(a), "\"held\":true") && has(entry(a), "time unknown") && row(a)->status == 3 && row(a)->error == "time unknown", "no time and the power was lost: held, time unknown");
    link(); run(700000);
    check(sends("entry", a) == 0, "never sent");
    cancel(a);
    check(entry(a) == "<none>" && !net::undoWaits(a), "and can be removed, without asking the server");
  }
  {  // an entry file that cannot be read
    boot(); uint32_t a = store(); flash.files[Queue::path(a).c_str()] = ""; restart();
    check(row(a) && row(a)->line == "An entry that cannot be read" && row(a)->clock == "--:--" && row(a)->status == 3 && row(a)->error == "cannot be read", "unreadable: shown as held");
    link(); run(700000);
    check(sends("entry", a) == 0, "never sent");
    size_t n = sock.sent.size(); cancel(a); run(1000);
    check(entry(a) == "<none>" && sends("undo", a, n) == 0 && !net::findCancel(a) && !row(a), "removed: the file and the row go, and nobody is asked (F10)");
    run(60000); restart();
    check(!row(a) && !net::findCancel(a), "and nothing comes back after a restart");
  }
  {  // after a restart, the list from flash
    boot(); link(); uint32_t a = store(); run(500); ackNo(a, "record_signed"); uint32_t b = store(), c = store(); run(500); ackOk(b); run(500); cancel(c); restart();
    check(row(a) && row(a)->status == 3 && row(a)->error == "record_signed", "held with its reason");
    check(!row(b), "a stored one is gone");
    check(row(c) && row(c)->undone, "one with a cancel waiting: undone");
    check(ns.done.size() == 2 && ns.done[0].seq > ns.done[1].seq, "newest first");
  }
  {  // frames from an old connection (F7)
    boot(); link(); run(500);
    auto post = [&](const std::string &f) { net::rxr.push({3, strdup(f.c_str())}); };
    int64_t offset = net::offsetMs;
    post(std::string("{\"type\":\"welcome\",\"now\":\"") + net::isoOf(wall).c_str() + "\"}");
    unlink(); net::wsWant = false; net::mode = net::OFF; pass(1800000); net::tick();
    check(net::offsetMs == offset && !net::welcomed, "a welcome from before an outage is thrown away");
    wsq::WsEv e; check(!net::rxr.pop(e), "the ring is empty");
    post("{\"type\":\"welcome\",\"now\":\"2020-01-01T00:00:00Z\"}"); net::wsWant = true; net::linkUp = false; net::wsPump();
    check(net::offsetMs == offset && !net::welcomed, "a frame while the socket is not up does not count");
  }
  {  // the clock is set again at a later welcome (F3)
    boot(); link(); run(500); wall += 5000; net::sendHello(); welcome();
    check(nowMs() == wall, "more than 1 s off: set");
    wall += 900; net::sendHello(); welcome();
    check(nowMs() == wall - 900, "less: left");
    wall += 9000; welcome();
    check(nowMs() == wall - 9900, "a welcome that answers no hello: nothing");
    boot(); net::mode = net::WIFI_WSS; net::txq = xQueueCreate(8, sizeof(net::WsTx)); net::linkUp = true; net::wsWant = true;
    net::sendHello(); int64_t asked = wall; pass(3000);
    frame(std::string("{\"type\":\"welcome\",\"now\":\"") + net::isoOf(asked).c_str() + "\"}");   // read when the hello arrived
    check(nowMs() == asked + 3000, "first time: the high end, so the clock is never behind");
  }
  {  // the clock on a link that stays up (F14)
    int64_t told = 0;                 // the server's time when it read the last request
    auto setup = [&](uint32_t back) {   // linked; the gateway answers each menu request after `back` ms, with `now`
      boot(); link(); run(500); gwMenus = false;
      gateway = [&, back](JsonDocument &d) {
        if (std::string(d["type"] | "") != "menu") return;
        told = wall; pass(back);
        frame(std::string("{\"type\":\"menu\",\"late\":true,\"now\":\"") + net::isoOf(told).c_str() + "\",\"menu\":" + menuJson("c1") + "}");
      };
    };
    auto off = [&] { return (long long)(nowMs() - wall); };
    for (int64_t drift : {5000LL, -5000LL}) {
      setup(0); wall += drift; run(31000);
      check(llabs(off()) <= 100, "drift of 5 s, either way: corrected at the next answer");
    }
    for (int64_t step : {40 * 60000LL, -120 * 60000LL}) {
      setup(0); wall += step; run(31000);
      check(llabs(off()) <= 100, "server clock 40 min forward, 2 h back: followed");
      size_t n = sock.sent.size(); int64_t at = wall; uint32_t a = store(); run(500);
      Sent e{}; for (auto &x : sent(n)) if (x.type == "entry" && x.seq == a) e = x;
      check(e.t == net::isoOf(at).c_str(), "an entry pressed right after the correction carries the right time");
    }
    {
      setup(5000); int64_t offset = net::offsetMs; run(65000);
      check(net::offsetMs == offset && told, "an answer 5 s late changes nothing");
      wall += 30000; run(40000);
      check(llabs(off() + 5000) <= 100, "a late answer outside the range moves to the nearer end");
    }
    {
      setup(0); int64_t offset = net::offsetMs;
      gateway = [](JsonDocument &d) { if (std::string(d["type"] | "") == "menu") menuFrame(); };
      wall += 60000; run(65000);
      check(net::offsetMs == offset, "an answer without `now` (older gateway) changes nothing");
      gateway = [](JsonDocument &d) { if (std::string(d["type"] | "") == "menu") frame("{\"type\":\"no_case\",\"now\":\"" + std::string(net::isoOf(wall).c_str()) + "\"}"); };
      run(31000);
      check(llabs(off()) <= 100, "no_case in answer to the request: used");
    }
    {
      setup(0); gateway = nullptr; run(500);
      int64_t offset = net::offsetMs; net::out = net::Req();
      std::string old = "{\"type\":\"menu\",\"now\":\"2020-01-01T00:00:00Z\",\"menu\":" + menuJson("c1") + "}";
      net::rxr.push({3, strdup(old.c_str())}); net::wsPump();
      check(net::offsetMs == offset, "a push with an old time in the ring changes nothing");
      net::menuOpen = true; net::menuOpenAt = millis(); net::rxr.push({3, strdup(old.c_str())}); net::wsPump();
      check(net::offsetMs == offset, "nor while no request is out");
    }
    {  // the first request is never answered in time, and its answer comes after the second request went out
      setup(0); gateway = nullptr; run(31000);
      int64_t offset = net::offsetMs, first = wall; net::needMenu = true; run(400);
      check(net::menuOpen && net::out.kind == 'M', "a request is out");
      run(31000); check(net::out.kind == 'M' || net::menuOpen, "the next one went out");
      net::needMenu = true; run(400);
      frame(std::string("{\"type\":\"menu\",\"now\":\"") + net::isoOf(first).c_str() + "\",\"menu\":" + menuJson("c1") + "}");
      check(net::offsetMs == offset, "an answer to an earlier request is judged from that request: nothing moves");
    }
    {  // an open Result keeps its remaining time
      setup(0); ackOk(store()); ns.mode = nav::Mode(); uint32_t a = store(); ackNo(a, "record_signed");
      check(ns.mode.kind == nav::Mode::RESULT, "a Result is open");
      int64_t left = ns.mode.until - nowMs(); wall += 40 * 60000LL; net::needMenu = true; net::lastSendAt = millis() - 1000; net::out = net::Req(); net::tickProtocol(millis());
      JsonDocument d; d["type"] = "menu"; while (answeredUpTo < sock.sent.size()) { JsonDocument s; deserializeJson(s, sock.sent[answeredUpTo++]); if (std::string(s["type"] | "") == "menu") gateway(s); }
      check(llabs(off()) <= 100 && ns.mode.kind == nav::Mode::RESULT && ns.mode.until - nowMs() == left, "the clock moved 40 min, the Result keeps its remaining time");
    }
  }
  {  // the clock moves: the held screen's `since` and the last hand move with it (version 6)
    boot(); link(); uint32_t a = store(); run(500);
    ns.mode = nav::Mode(); ns.mode.kind = nav::Mode::HELD; ns.mode.seq = a; ns.mode.since = nowMs(); ns.mode.hasSince = true;
    int64_t since = ns.mode.since, hand = ns.hand;
    wall += 40 * 60000LL; net::sendHello(); welcome();
    int64_t moved = ns.mode.since - since;
    check(llabs(moved - 40 * 60000LL) <= 100 && ns.hand - hand == moved, "since and hand moved with the clock");
    ns.mode = nav::Mode(); hand = ns.hand; wall -= 20 * 60000LL; net::sendHello(); welcome();
    check(llabs(ns.hand - hand + 20 * 60000LL) <= 100, "on a screen without a window, hand moves too");
  }
  {  // stored, and its file cannot be deleted
    boot(); link(); uint32_t a = store(); flash.unremovable = Queue::path(a).c_str(); size_t n = sock.sent.size(); run(500); ackOk(a); ns.mode = nav::Mode();
    uint32_t b = store(); run(60000);
    check(sends("entry", a, n) == 1, "not sent again from this power-on");
    check(sends("entry", b, n) >= 1, "and the younger entry goes");
    ackOk(b); run(500); n = sock.sent.size(); cancel(a); run(1000);
    check(sends("undo", a, n) == 1 && entry(a) != "<none>", "a cancel asks the server, although the file is still there");
    undoneOk(a); run(500);
    check(!row(a) && !net::findCancel(a), "cancelled: the row goes");
    boot(); link(); a = store(); flash.unremovable = Queue::path(a).c_str(); run(500); ackOk(a); flash.unremovable = ""; restart(); link(); n = sock.sent.size(); run(1000);
    check(sends("entry", a, n) == 1, "after a restart it is sent once more");
    frame("{\"type\":\"ack\",\"seq\":" + num(a) + ",\"ok\":true,\"dup\":true}"); run(60000);
    check(entry(a) == "<none>" && sends("entry", a, n) == 1, "answered as a copy and deleted");
  }
  {  // review round 2: the stored entry's file can be neither deleted nor read
    boot(); link(); uint32_t a = store(); flash.unremovable = Queue::path(a).c_str(); run(500); ackOk(a); flash.files[Queue::path(a).c_str()] = "";
    size_t n = sock.sent.size(); cancel(a); run(5000);
    check(sends("undo", a, n) == 1, "the cancel asks the server, and it goes out although the file is there");
    undoneOk(a); run(500);
    check(!row(a) && !net::findCancel(a), "answered: the row goes");
  }
  {  // ok, the flash works again, cancel
    boot(); link(); uint32_t a = store(); flash.unremovable = Queue::path(a).c_str(); run(500); ackOk(a); flash.unremovable = "";
    size_t n = sock.sent.size(); cancel(a); run(5000);
    check(sends("undo", a, n) == 1, "ok, the flash works again, cancel: the server is asked");
    undoneOk(a); run(500);
    check(!row(a) && entry(a) == "<none>" && !net::findCancel(a), "and then file, row and cancel are gone");
  }
  {  // the flash took no writes at the first welcome: the entry gets its time when its turn comes
    boot(); int64_t at = wall; uint32_t a = store(); flash.full = true; link(); run(5000);
    check(!has(entry(a), "\"t_ms\"") && sends("entry", a) == 0, "no time could be written: nothing is sent");
    flash.full = false; run(70000);
    Sent e{}; for (auto &x : sent()) if (x.type == "entry" && x.seq == a) e = x;
    check(sends("entry", a) >= 1 && e.t == net::isoOf(at).c_str(), "the flash takes it: sent with the time of the press");
  }
  {  // a menu request that is a minute late goes before what has failed already, not before a first try
    boot(); link(); for (int k = 0; k < 12; k++) store();
    run(20000 * 12 + 60000);   // no entry is ever answered: each has been tried once
    size_t n = sock.sent.size(); run(200000);
    int menus = 0; for (auto &m : sent(n)) menus += m.type == "menu";
    check(menus >= 2, "12 entries without an answer: the menu is still asked for, about every 80 s");
  }
  {  // a cancel answered twice: first refused, then ok
    boot(); link(); uint32_t a = store(); run(500); ackOk(a); cancel(a); run(1000); undoneNo(a, "record_signed");
    check(row(a) && row(a)->hasStands && net::findCancel(a), "refused first");
    undoneOk(a);
    check(!row(a) && !net::findCancel(a) && file("/undos.json") == "[]", "then ok: the row and the cancel in /undos.json are both gone");
    restart();
    check(!row(a) && !net::findCancel(a), "and stay gone after a restart");
  }
  {  // 49.7 days
    boot(); hostMillis = 0xFFFFFFFFu - 1500; net::uptimeMs(); link(); uint32_t a = store(); run(500);
    size_t n = sock.sent.size(); ackRetry(a); run(4000);
    check(sends("entry", a, n) == 1, "a retry across the wrap of millis(): sent again after 3 s");
    ackOk(a);
    int64_t at = wall; n = sock.sent.size(); uint32_t b = store(); run(1000);
    Sent e{}; for (auto &x : sent(n)) if (x.type == "entry" && x.seq == b) e = x;
    check(e.t == net::isoOf(at).c_str(), "a press after the wrap has the right time, with no new welcome");
    ackOk(b); n = sock.sent.size(); run(35000);
    int menus = 0; for (auto &m : sent(n)) menus += m.type == "menu";
    check(menus >= 1 && menus <= 3, "the menu request keeps its period");
    pass(2200000000u); net::uptimeMs(); n = sock.sent.size(); net::lastSendAt = millis() - 1000; uint32_t c = store(); run(1000);
    check(sends("entry", c, n) == 1, "25 days after a pause nothing blocks sending");
  }
  return done("proto");
}
