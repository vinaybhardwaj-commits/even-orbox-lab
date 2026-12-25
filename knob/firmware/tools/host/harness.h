// The knob on a bench: the fakes of netstub.h, a clock, a gateway the test plays, and restarts. A person's input goes through knob.ino's own feed(),
// and a restart runs the lines setup() has for the state from flash (both cut out by cut.sh).
#pragma once
#include "netstub.h"
#include "../../knob/fixture.h"
#include <functional>
#include "knob-feed.inc"
#include "knob-boot.inc"
#include "check.h"

static int64_t wall = 1798200000000LL;   // the real time, kept by the gateway
static std::string quiet;                // what the knob wrote to serial
static std::function<void(JsonDocument &)> gateway;   // answers a frame the socket took (empty: silence)
static size_t answeredUpTo = 0;
static std::string gwCase = "c1"; static bool gwLate = true, gwSigned = false, gwMenus = true;   // what a menu request is answered with

static std::string menuJson(const char *caseId, bool signedRec = false) {
  JsonDocument d; deserializeJson(d, FIXTURE_JSON);
  d["caseId"] = caseId; d["demo"] = false; d["signed"] = signedRec; d["case"]["label"] = std::string("OT 3 ") + caseId;
  std::string s; serializeJson(d, s); return s;
}
static void frame(const std::string &f) { net::onFrame(f.c_str()); }
static void welcome() { frame(std::string("{\"type\":\"welcome\",\"now\":\"") + net::isoOf(wall).c_str() + "\"}"); }
/** A push; with `answer`, the gateway's answer to the knob's own request, which also has `now`. */
static void menuFrame(const char *caseId = "c1", bool late = true, bool signedRec = false, bool answer = false) {
  gwCase = caseId; gwLate = late; gwSigned = signedRec;
  std::string now = answer ? std::string("\"now\":\"") + net::isoOf(wall).c_str() + "\"," : std::string();
  frame(std::string("{\"type\":\"menu\",") + now + (late ? "\"late\":true," : "") + "\"menu\":" + menuJson(caseId, signedRec) + "}");
}
/** A restart: everything in RAM is new, flash and NVS stay. */
static void restart(const std::string &menu = menuJson("c1")) {
  flash.powerAt = -1;
  hostMillis += 1000; wall += 1000;
  net::mode = net::OFF; net::synced = false; net::offsetMs = 0; net::linkUp = false; net::welcomed = false; net::out = net::Req(); net::needMenu = false;
  net::helloOpen = false; net::menuOpen = false; net::nextMenuAt = 0; net::lastSendAt = 0; net::helloAt = 0; net::bridgeAt = 0; net::qCheckAt = 0; net::paused = false; net::pauseAt = 0; net::late = false;
  net::cancels.clear(); net::cancelsDirty = false; net::importPending = false; net::cancelsTriedAt = 0;
  net::book = hold::Book(); net::lastCaseKey = ""; net::lastCaseNoted = ""; net::unknownCount = 0; net::wsWant = false; net::txq = nullptr;
  net::cAcked = net::cRefused = net::cRetried = net::cMenus = net::cMenusDropped = net::cFrames = 0;
  sock = FakeSocket(); answeredUpTo = 0; flashes.clear(); gateway = nullptr; gwCase = "c1"; gwLate = true; gwSigned = false; gwMenus = true;
  Q = Queue(); Q.begin();
  curMenu = 0; loadMenu(menu.c_str(), menus[0]);
  startFromFlash();
}
static void boot() { flash = FakeFlash(); nvs.clear(); Serial.capture = &quiet; quiet.clear(); restart(); }
/** The socket is up and welcomed. `late`: the gateway and the app know the rule. */
static void link(bool late = true, const char *caseId = "c1") {
  net::mode = net::WIFI_WSS; net::txq = xQueueCreate(8, sizeof(net::WsTx)); net::linkUp = true; net::wsWant = true;
  welcome(); menuFrame(caseId, late);
}
static void unlink() { net::linkDown("test"); }
static void pass(uint32_t ms) { hostMillis += ms; wall += ms; }
static void run(uint32_t ms) {
  for (uint32_t t = 0; t < ms; t += 100) {
    pass(100);
    net::tickProtocol(millis());
    while (answeredUpTo < sock.sent.size()) {
      JsonDocument d; deserializeJson(d, sock.sent[answeredUpTo++], DeserializationOption::NestingLimit(40));
      if (std::string(d["type"] | "") == "menu" && gwMenus) menuFrame(std::string(gwCase).c_str(), gwLate, gwSigned, true);
      else if (gateway) gateway(d);
    }
  }
}
// ---- what the gateway says ----
static std::string num(uint32_t s) { return std::to_string(s); }
static void ackOk(uint32_t s) { frame("{\"type\":\"ack\",\"seq\":" + num(s) + ",\"ok\":true}"); }
static void ackNo(uint32_t s, const char *err = "case_closed") { frame("{\"type\":\"ack\",\"seq\":" + num(s) + ",\"ok\":false,\"error\":\"" + err + "\"}"); }
static void ackRetry(uint32_t s) { frame("{\"type\":\"ack\",\"seq\":" + num(s) + ",\"ok\":false,\"retry\":true,\"error\":\"wait\"}"); }
static void undoneOk(uint32_t s) { frame("{\"type\":\"undone\",\"seq\":" + num(s) + ",\"ok\":true}"); }
static void undoneNo(uint32_t s, const char *err = "case_closed") { frame("{\"type\":\"undone\",\"seq\":" + num(s) + ",\"ok\":false,\"error\":\"" + err + "\"}"); }
/** Answers every entry and cancel with yes. */
static void allOk(JsonDocument &d) {
  std::string t = d["type"] | "";
  if (t == "entry") ackOk(d["seq"]); else if (t == "undo") undoneOk(d["seq"]);
}
// ---- what was sent ----
struct Sent { std::string type; uint32_t seq; int off; std::string t; };
static std::vector<Sent> sent(size_t from = 0) {
  std::vector<Sent> r;
  for (size_t i = from; i < sock.sent.size(); i++) {
    JsonDocument d; deserializeJson(d, sock.sent[i], DeserializationOption::NestingLimit(40));
    r.push_back({d["type"] | "", d["seq"] | (uint32_t)0, d["off"] | -1, d["t"] | ""});
  }
  return r;
}
static int sends(const char *type, uint32_t seq, size_t from = 0) { int n = 0; for (auto &m : sent(from)) if (m.type == type && m.seq == seq) n++; return n; }
// ---- what a person does ----
static void in(nav::Input::Type t, int dir = 0) { nav::Input i; i.type = t; i.dir = dir; feed(i); }
static void tap(int index) { nav::Input i; i.type = nav::Input::TAP; i.index = index; feed(i); }
static void button(const char *id) { nav::Input i; i.type = nav::Input::BUTTON; i.s = id; feed(i); }
/** Drugs, the fourth row, Save. */
static uint32_t store() { ns.mode = nav::Mode(); tap(0); tap(3); button("save"); return (uint32_t)ns.seq; }
/** The same, chosen to have happened 10 minutes earlier. */
static uint32_t storeEarlier() { ns.mode = nav::Mode(); tap(0); tap(3); in(nav::Input::HOLD); for (int k = 0; k < 3; k++) in(nav::Input::TURN, 1); in(nav::Input::PRESS); return (uint32_t)ns.seq; }
/** Removes an entry as the screens do (the effect `undo`). */
static void cancel(uint32_t s) { for (auto &d : ns.done) if (d.seq == (int)s) d.undone = true; net::undoReq(s); }
static const nav::Done *row(uint32_t s) { for (auto &d : ns.done) if (d.seq == (int)s) return &d; return nullptr; }
static std::string file(const std::string &p) { auto f = flash.files.find(p); return f == flash.files.end() ? std::string("<none>") : f->second; }
static std::string entry(uint32_t s) { return file(Queue::path(s).c_str()); }
static bool has(const std::string &text, const std::string &part) { return text.find(part) != std::string::npos; }
static int count(const std::string &text, const std::string &part) { int n = 0; for (size_t p = text.find(part); p != std::string::npos; p = text.find(part, p + 1)) n++; return n; }
