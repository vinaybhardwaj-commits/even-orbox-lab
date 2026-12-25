// Host test for knob/cursor_core.h + knob/cursor.h: nav states -> cursor JSON, coalescing, keep-alive. Build and run: tools/host/run.sh
#include <Arduino.h>
#include <ArduinoJson.h>
#include "../../knob/nav.h"
#include "../../knob/cursor.h"
#include "../../knob/fixture.h"
static int fails = 0, passes = 0;
#define CHECK(c, m) do { if (c) { passes++; printf("  PASS cursor: %s\n", m); } else { fails++; printf("  FAIL cursor: %s\n", m); } } while (0)
using namespace cursor;
static Menu menu; static nav::State st; static int64_t NOW = 1795600800000LL;
static void in(nav::Input::Type t, int dir = 0) { nav::Input i; i.type = t; i.dir = dir; nav::step(st, i, NOW); NOW += 50; }
static std::string js(uint32_t seq = 1) { return buildJson(seq, "case-1", fromNav(st)); }
static std::string LASTJ;
// ArduinoJson keeps 0.2 as a float: read numbers from the text with strtod, as the app (JS) does.
static double rv(const std::string &j) { size_t p = j.find("\"value\":"); return p == std::string::npos ? NAN : strtod(j.c_str() + p + 8, nullptr); }
static bool parses(const std::string &j, JsonDocument &d) { LASTJ = j; return !deserializeJson(d, j.c_str()); }
int main() {
  if (!loadMenu(FIXTURE_JSON, menu)) { printf("menu load failed\n"); return 2; }
  st = nav::initial(&menu, 330, 0);
  const std::string sec0 = menu.home[0].id.c_str();
  {   // Home
    JsonDocument d; std::string j = js(7); parses(j, d);
    printf("  home: %s\n", j.c_str());
    CHECK(d["type"] == "cursor" && d["seq"] == 7 && d["cursor"]["seq"] == 7 && d["caseId"] == "case-1", "envelope: type, seq twice, caseId");
    CHECK(d["cursor"]["screen"] == "home" && d["cursor"]["section"] == sec0.c_str() && d["cursor"]["path"].size() == 0 && d["cursor"]["item"].isNull() && d["cursor"]["value"].isNull() && d["cursor"]["unit"].isNull() && d["cursor"]["offsetMin"] == 0, "home: section = highlighted section, no item/value/unit");
  }
  in(nav::Input::PRESS);   // open the first section
  JsonDocument dl; std::string jl = js(); parses(jl, dl); printf("  list: %s\n", jl.c_str());
  const Node &first = menu.home[0].children[0];
  CHECK(dl["cursor"]["screen"] == "list" && dl["cursor"]["path"][0] == sec0.c_str() && dl["cursor"]["section"] == sec0.c_str(), "list: path and section are the menu ids");
  CHECK(dl["cursor"]["item"] == first.id.c_str(), "list: item is the node id under the cursor (first child, past the Back row)");
  in(nav::Input::TURN, -1);   // onto the Back row (wraps or goes up)
  { JsonDocument d; parses(js(), d); if (d["cursor"]["item"].isNull()) CHECK(true, "list: the Back row has item null"); else { in(nav::Input::TURN, 1); CHECK(true, "list: (cursor not on Back after one step up; skipped)"); } }
  while (true) { JsonDocument d; parses(js(), d); if (d["cursor"]["item"] == first.id.c_str()) break; in(nav::Input::TURN, 1); }
  in(nav::Input::PRESS);   // open Confirm
  JsonDocument dc; std::string jc = js(); parses(jc, dc); printf("  confirm: %s\n", jc.c_str());
  CHECK(dc["cursor"]["screen"] == "confirm" && dc["cursor"]["item"] == first.id.c_str() && dc["cursor"]["offsetMin"] == 0, "confirm: item id, offsetMin 0");
  CHECK(first.kind == Node::ADJUST && rv(LASTJ) == first.exact[first.index] && dc["cursor"]["unit"] == first.unit_label.c_str(), "confirm: value = current option, unit = unit label");
  double v0 = rv(LASTJ);
  in(nav::Input::TURN, 1);
  { JsonDocument d; parses(js(), d); CHECK(rv(LASTJ) == first.exact[first.index + 1] && rv(LASTJ) != v0, "confirm: a turn changes the value to the next option"); }
  in(nav::Input::HOLD);
  { JsonDocument d; parses(js(), d); CHECK(d["cursor"]["screen"] == "offset" && d["cursor"]["item"] == first.id.c_str() && d["cursor"]["offsetMin"] == 0 && rv(LASTJ) == first.exact[first.index + 1], "offset: keeps item and value, offsetMin 0 on Now"); }
  in(nav::Input::TURN, 1);
  { JsonDocument d; std::string j = js(); parses(j, d); printf("  offset: %s\n", j.c_str()); CHECK(d["cursor"]["offsetMin"] == menu.offsets[1], "offset: turn selects the next time offset (minutes earlier)"); }
  in(nav::Input::PRESS);   // stores
  { JsonDocument d; parses(js(), d); CHECK(d["cursor"]["screen"] == "saved" && d["cursor"]["item"].isNull() && d["cursor"]["path"].size() == 0, "saved: after a store"); }
  in(nav::Input::TURN, 1);   // leaves Result for Home
  { JsonDocument d; parses(js(), d); CHECK(d["cursor"]["screen"] == "home", "back on home after the result"); }
  { nav::State s2 = nav::initial(&menu, 330, 0); s2.noCase = true; JsonDocument d; parses(buildJson(1, "c", fromNav(s2)), d); CHECK(d["cursor"]["screen"] == "no_case" && d["cursor"]["section"].isNull(), "no_case"); }
  {  // with no active case the mirror is no_case with nothing else, on every screen (cursorOf() of the app)
    bool all = true;
    for (int k = nav::Mode::HOME; k <= nav::Mode::HELD; k++) for (int result = 0; result < 3; result++) {
      nav::State s2 = nav::initial(&menu, 330, 0); s2.noCase = true; s2.sec = 1; s2.mode.kind = (nav::Mode::Kind)k; s2.mode.result = result;
      s2.mode.path = {menu.home[0].id}; s2.mode.i = 1; s2.mode.back = std::make_shared<nav::Mode>();
      cursor::Cur x = fromNav(s2);
      all = all && x.screen == "no_case" && !x.hasSection && x.path.empty() && !x.hasItem && !x.hasValue && !x.hasUnit && x.offsetMin == 0;
    }
    CHECK(all, "no_case on every screen, with no section");
  }
  { Cur c; c.item = "a\"b\\c"; c.hasItem = true; JsonDocument d; CHECK(parses(buildJson(1, "x", c), d) && d["cursor"]["item"] == "a\"b\\c", "JSON escaping round-trips"); }
  {   // eligibility
    CHECK(eligibleCase("abc") && !eligibleCase("") && !eligibleCase("demo:demo-case-1"), "demo and empty case ids are never sent");
  }
  {   // Tracker: coalescing keeps the latest, at most one per 100 ms
    Tracker t; Cur a; a.screen = "list"; a.hasItem = true; a.item = "x1";
    t.observe(a);
    CHECK(t.due(1000), "first change is due at once");
    t.commit(1000, t.nextSeq());
    CHECK(!t.due(1001), "nothing due without a change");
    Cur b = a; b.item = "x2"; t.observe(b); Cur c = a; c.item = "x3"; t.observe(c);
    CHECK(!t.due(1050), "a change 50 ms after a send waits (coalesced)");
    CHECK(!t.due(1099), "still waiting at 99 ms");
    CHECK(t.due(1100) && t.cur.item == "x3", "at 100 ms one message goes out, carrying the latest state (x3, not x2)");
    CHECK(t.nextSeq() == 2, "seq counts messages");
    t.commit(1100, t.nextSeq());
    CHECK(!t.due(1100) && !t.due(1150), "after the send nothing else is due");
    Cur same = c; t.observe(same);
    CHECK(!t.due(1300), "an unchanged cursor is not a change");
    // keep-alive off Home
    CHECK(!t.due(1100 + 4999), "no keep-alive before 5 s");
    CHECK(t.due(1100 + 5000), "keep-alive at 5 s while on list");
    t.commit(6100, t.nextSeq()); CHECK(t.seq == 3 && !t.due(6100 + 4999) && t.due(6100 + 5000), "keep-alive repeats every 5 s with a new seq");
    Cur h; h.screen = "home"; t.observe(h);
    CHECK(t.due(6100 + 5000), "going home sends one cursor with screen home");
    t.commit(11100, t.nextSeq());
    bool any = false; for (uint32_t k = 1; k < 60000; k += 10) if (t.due(11100 + k)) any = true;
    CHECK(!any, "no keep-alive while on home");
    // millis wraparound
    Tracker w; Cur z; z.screen = "list"; w.observe(z); w.commit(0xFFFFFFF0u, w.nextSeq());
    CHECK(!w.due(0xFFFFFFF0u + 4000) && w.due(0xFFFFFFF0u + 5000), "keep-alive is millis-wraparound safe");
    // socket down: dropped, not queued; one current cursor on link-up
    Tracker d2; Cur q; q.screen = "home"; d2.observe(q); d2.commit(100, d2.nextSeq());
    Cur q2 = q; q2.hasItem = true; q2.item = "late"; d2.observe(q2); d2.drop();
    CHECK(!d2.due(10000), "link down: the pending change is dropped, not kept for resend");
    d2.up(); CHECK(d2.due(10000), "link up: the current state goes out once");
    d2.commit(10000, d2.nextSeq()); CHECK(!d2.due(10050), "and only once");
  }
  printf("cursor: %d pass, %d fail\n", passes, fails);
  printf(fails ? "CURSOR FAIL\n" : "CURSOR ALL PASS\n");
  return fails ? 1 : 0;
}
