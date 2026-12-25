// The C++ side of nav-diff.sh: replays the runs that nav-diff.mjs made with ref/nav.ts through knob/nav.h and writes one JSON line per step.
// usage: nav-diff <menus.json> <runs.jsonl>   (one run per line: {"done":[...],"seq":n,"menu":k,"steps":[{"now":ms,"in":{...}}]})
#include "../../knob/nav.h"
#include <fstream>
#include <iostream>
#include <string>

static String str(JsonVariantConst v) { return String(v.is<const char *>() ? v.as<const char *>() : ""); }

static void modeOut(JsonObject o, const nav::Mode &m) {
  using M = nav::Mode;
  static const char *K[] = {"home", "list", "confirm", "offset", "result", "last", "cancel", "notice", "held"};
  o["kind"] = K[m.kind];
  auto path = [&](const char *key, const std::vector<String> &p) { JsonArray a = o[key].to<JsonArray>(); for (const String &x : p) a.add(x); };
  switch (m.kind) {
    case M::HOME: case M::LAST: o["i"] = m.i; break;
    case M::LIST: o["i"] = m.i; path("path", m.path); break;
    case M::CONFIRM: path("path", m.path); o["id"] = m.id; o["option"] = m.option; o["offsetMin"] = m.offsetMin; o["gone"] = m.gone; break;
    case M::OFFSET:
      o["i"] = m.i; o["line"] = m.pending.line;
      if (m.hasSrc) { path("srcPath", m.srcPath); o["srcId"] = m.srcId; }
      modeOut(o["back"].to<JsonObject>(), *m.back); break;
    case M::RESULT: o["result"] = m.result; o["line"] = m.line; o["clock"] = m.clock; o["entrySeq"] = m.entrySeq; o["until"] = m.until; o["arm"] = m.arm; o["calm"] = m.calm; break;
    case M::CANCEL: o["seq"] = m.seq; break;
    case M::HELD: o["seq"] = m.seq; o["arm"] = m.arm; if (m.hasSince) o["since"] = m.since; break;
    case M::NOTICE: o["text"] = m.text; o["until"] = m.until; if (m.hasBody) o["body"] = m.body; o["i"] = m.i; o["calm"] = m.calm; break;
  }
}
static void screenOut(JsonObject o, const nav::Screen &s) {
  o["header"] = s.header; o["title"] = s.title; o["hint"] = s.hint; o["selected"] = s.selected; o["ring"] = s.ring;
  if (s.hasValue) o["value"] = s.value;
  JsonArray it = o["items"].to<JsonArray>();
  for (auto &i : s.items) { JsonArray a = it.add<JsonArray>(); a.add(i.index); a.add(i.text); a.add(i.selected); a.add(i.held); }
  JsonArray b = o["buttons"].to<JsonArray>();
  for (auto &x : s.buttons) { JsonArray a = b.add<JsonArray>(); a.add(x.id); a.add(x.label); }
  JsonArray sec = o["sections"].to<JsonArray>();
  for (auto &x : s.sections) { JsonArray a = sec.add<JsonArray>(); a.add(x.index); a.add(x.label); a.add(x.icon); a.add(x.selected); if (x.hasTotal) a.add(x.total); }
}

int main(int, char **argv) {
  std::ifstream mf(argv[1]); JsonDocument md;
  if (deserializeJson(md, mf, DeserializationOption::NestingLimit(40))) { fprintf(stderr, "menus\n"); return 2; }
  static Menu menus[16]; int nm = 0;
  for (JsonVariantConst v : md.as<JsonArrayConst>()) if (!loadMenuVar(v, menus[nm++])) { fprintf(stderr, "menu %d\n", nm - 1); return 2; }
  std::ifstream rf(argv[2]); std::string line;
  while (std::getline(rf, line)) {
    JsonDocument run; if (deserializeJson(run, line)) { fprintf(stderr, "run\n"); return 2; }
    std::vector<nav::Done> done;
    for (JsonObjectConst d : run["done"].as<JsonArrayConst>()) {
      nav::Done x; x.seq = d["seq"]; x.caseId = str(d["caseId"]); x.line = str(d["line"]); x.clock = str(d["clock"]);
      String st = str(d["status"]); x.status = st == "queued" ? 0 : st == "saved" ? 1 : 3;
      x.undone = d["undone"] | false; x.error = str(d["error"]); x.label = str(d["label"]);
      x.hasStands = !d["stands"].isNull(); x.stands = str(d["stands"]); x.told = d["told"] | false;
      done.push_back(x);
    }
    nav::State s = nav::initial(&menus[(int)run["menu"]], 330, run["seq"] | 0, done);
    for (JsonObjectConst step : run["steps"].as<JsonArrayConst>()) {
      JsonObjectConst j = step["in"];
      int64_t now = step["now"].as<int64_t>();
      String type = str(j["type"]);
      nav::Effect e;
      if (type == "host") {  // the host's own refused Result
        nav::Mode m; m.kind = nav::Mode::RESULT; m.result = 2; m.line = str(j["line"]); m.until = now + nav::RESULT_MS; s.mode = m;
      } else {
        nav::Input in;
        static const struct { const char *n; nav::Input::Type t; } T[] = {{"turn", nav::Input::TURN}, {"press", nav::Input::PRESS}, {"hold", nav::Input::HOLD}, {"touchHold", nav::Input::TOUCH_HOLD},
          {"tap", nav::Input::TAP}, {"swipe", nav::Input::SWIPE}, {"button", nav::Input::BUTTON}, {"tick", nav::Input::TICK}, {"ack", nav::Input::ACK}, {"undo_ack", nav::Input::UNDO_ACK}, {"menu", nav::Input::MENU}, {"no_case", nav::Input::NO_CASE}};
        for (auto &t : T) if (type == t.n) in.type = t.t;
        in.dir = type == "turn" ? (int)(j["dir"] | 0) : 0; in.index = j["index"] | 0; in.s = type == "swipe" ? str(j["dir"]) : str(j["id"]);
        in.seq = j["seq"] | 0; in.ok = j["ok"] | false; in.error = str(j["error"]);
        if (type == "menu") in.menu = &menus[(int)j["menu"]];
        e = nav::step(s, in, now);
      }
      JsonDocument o;
      modeOut(o["mode"].to<JsonObject>(), s.mode);
      JsonArray rows = o["done"].to<JsonArray>();
      for (const nav::Done &d : s.done) {
        JsonArray a = rows.add<JsonArray>(); a.add(d.seq); a.add(d.caseId); a.add(d.line); a.add(d.clock); a.add(d.status); a.add(d.undone); a.add(d.error); a.add(d.label);
        if (d.hasStands) a.add(d.stands); else a.add(nullptr);
        a.add(d.told);
      }
      o["sec"] = s.sec; if (s.hasHand) o["hand"] = s.hand; else o["hand"] = nullptr; o["noCase"] = s.noCase; o["seq"] = s.seq; o["case"] = s.menu->caseId;
      if (e.kind == nav::Effect::STORE) { JsonObject x = o["effect"]["store"].to<JsonObject>(); x["caseId"] = e.caseId; x["body"] = serialized(e.body); x["off"] = e.t_offset_min; x["seq"] = e.seq; x["line"] = e.line; }
      else if (e.kind == nav::Effect::UNDO) o["effect"]["undo"] = e.seq;
      else if (e.kind == nav::Effect::SEEN) o["effect"]["seen"] = e.seq;
      screenOut(o["screen"].to<JsonObject>(), nav::screen(s));
      std::string out; serializeJson(o, out);
      for (unsigned char c : out) if (c < 0x20) printf("\\u%04x", c); else putchar(c);   // ArduinoJson writes some control characters raw
      putchar('\n');
    }
  }
}
