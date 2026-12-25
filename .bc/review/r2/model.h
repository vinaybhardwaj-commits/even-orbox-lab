// Round 2. The world around the knob: true time, the clock of the server (which can step), the gateway and the app in their new and old versions, the ws task, power.
// The gateway follows knob-gateway/src/gateway.ts: one message at a time per connection, one lock per device for entries and cancels, `now` read when an answer to a
// menu request is sent, a second look after a refusal, a cancel of a closed case only for the last stored entry within 10 s. The app follows late-rule.ts.
// The firmware is the real net.h, queue.h, hold.h, nav.h and feed() of knob.ino.
#pragma once
#include <algorithm>
#include <deque>
#include <functional>
#include <vector>
#include <stddef.h>
#include <stdint.h>
#ifndef OLDFW                 // OLDFW: the firmware of 9f07869 or ff256e3, before hold.h
#define class struct          // the review looks into hold::Book
#include "hold.h"
#undef class
#endif
#include "fw.h"
#include "net.h"
#ifdef NOCURSOR               // ff256e3: no cursor slot
namespace net { static char *curSlot = nullptr; static SemaphoreHandle_t curMu = nullptr; }
#endif

static int64_t T = 0, bootT = 0;       // true time (epoch ms) now, and at power on
static int64_t srvOff = 0;             // the server's clock minus the true time
static int64_t readOff = 0;            // the same at the moment the newest frame that reached the knob was sent
static uint32_t millisAtBoot = 2000;
static std::vector<std::string> *traceTo = nullptr;
static std::string serialText;
static int64_t S() { return T + srvOff; }
static std::string hhmmss(int64_t t) { char b[32]; int64_t s = (t / 1000) % 86400; snprintf(b, sizeof b, "%02d:%02d:%02d.%03d", (int)(s / 3600), (int)(s / 60 % 60), (int)(s % 60), (int)(t % 1000)); return b; }
static void say(const std::string &s) { if (traceTo) traceTo->push_back("  " + hhmmss(T) + " " + s); }

// ---- the app ----
static const int64_t FOREVER = INT64_MAX;
struct Change { std::string was, is; int64_t at; };                  // a line of the history, `at` in the server's clock
struct Case { std::string label; bool isSigned = false; std::vector<std::pair<int64_t, int64_t>> active; };   // `active`: in true time, for the oracle
struct Stored { std::string caseId, body; int64_t t; int off; int64_t at, trueAt; bool voided = false; bool late = false; };
struct Behaviour { int kind = 0, left = 0, latency = 30, net = 10; };
enum { B_NORMAL, B_RETRY, B_STORE_RETRY, B_STORE_SILENT, B_SILENT, B_ERROR, B_STORE_ERROR, B_REFUSE, B_STORE_DROP, B_KINDS };
static const char *BNAME[] = {"normal", "retry", "stored but retry", "stored, no answer", "no answer", "error frame", "stored, error frame", "refused with a sentence", "stored, link drops"};
struct Msg { std::string json; Behaviour b; };
struct Conn { std::deque<Msg> in; bool busy = false; int64_t doneAt = 0; bool hello = false; bool toldAny = false; std::string told; };
struct Reply { int64_t at; int conn; std::string json; int64_t off; };   // off: srvOff when it was sent
struct Server {
  std::map<std::string, Case> cases;
  std::vector<Change> history;
  std::string activeCase;
  bool newApp = true, newGw = true;
  std::map<uint32_t, Stored> rec;
  std::map<int, Conn> conns;
  std::deque<Reply> wire;                // answers on their way, in the order they were sent
  int lockedBy = 0;                      // the connection whose entry or cancel is being worked on
  uint32_t lastSeq = 0;
  int64_t followAt = 0;
  Behaviour b;
  std::function<int(uint32_t)> poison;   // per number: a behaviour that never changes
  int unknownUndo = 0, reuse = 0, storedTwice = 0; bool dropNow = false;
  long entries = 0, undos = 0, menus = 0;
  std::map<uint32_t, int> refusedBefore; // how often each entry was refused for good
  std::map<uint32_t, int64_t> firstSent; // when an entry first reached the gateway (true time)
  std::map<uint32_t, int> undoRefused;   // cancels refused for good
} static srv;

static long heldToOld = 0;              // held entries sent while the server is an old one
static std::string esc(const std::string &s) { std::string o; for (char c : s) { if (c == '"' || c == '\\') o += '\\'; o += c; } return o; }
static std::string menuJson(const std::string &id, const std::string &label, bool isSigned, bool demo) {
  return "{\"v\":2,\"vocab_version\":1,\"caseId\":\"" + id + "\",\"case\":{\"label\":\"" + esc(label) + "\"},\"signed\":" + (isSigned ? "true" : "false") + ",\"demo\":" + (demo ? "true" : "false") + ",\"offsets\":[0,2,5,10],\"home\":["
    "{\"kind\":\"section\",\"id\":\"drugs\",\"label\":\"Drugs\",\"icon\":\"pill\",\"children\":["
      "{\"kind\":\"entry\",\"id\":\"e1\",\"label\":\"Alpha\",\"line\":\"Alpha given\",\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"alpha\"}}},"
      "{\"kind\":\"entry\",\"id\":\"e2\",\"label\":\"Gamma\",\"line\":\"Gamma given\",\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"gamma\",\"dose\":12.5}}},"
      "{\"kind\":\"adjust\",\"id\":\"a1\",\"label\":\"Beta\",\"line_template\":\"Beta {v} mg\",\"field\":\"dose\",\"unit_label\":\"mg\",\"options\":[0.1,0.2,0.3,12.5],\"index\":1,\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"beta\",\"dose\":0.2}}}]},"
    "{\"kind\":\"section\",\"id\":\"loss\",\"label\":\"Blood loss\",\"icon\":\"droplet\",\"direct\":true,\"children\":[{\"kind\":\"adjust\",\"id\":\"bl\",\"label\":\"Blood loss\",\"line_template\":\"Blood loss {v} mL\",\"field\":\"volume_ml\",\"unit_label\":\"mL\",\"options\":[50,100,150,200],\"index\":0,\"body\":{\"entry\":{\"group\":\"loss\",\"entry\":\"blood\",\"volume_ml\":50}}}]},"
    "{\"kind\":\"section\",\"id\":\"case\",\"label\":\"Case\",\"icon\":\"clipboard-list\",\"children\":[{\"kind\":\"case\"},{\"kind\":\"last\"}]}]}";
}
static std::string menuFrame(bool answer) {
  std::string now = answer && srv.newGw ? ",\"now\":\"" + std::string(net::isoOf(S()).c_str()) + "\"" : std::string();
  if (srv.activeCase.empty()) return "{\"type\":\"no_case\"" + now + "}";
  Case &c = srv.cases[srv.activeCase];
  return "{\"type\":\"menu\",\"menu\":" + menuJson(srv.activeCase, c.label, c.isSigned, false) + (srv.newGw && srv.newApp ? ",\"late\":true" : "") + now + "}";
}
static void setActive(const std::string &id) {
  if (srv.activeCase == id) return;
  srv.history.push_back({srv.activeCase, id, S()});
  if (!srv.activeCase.empty()) srv.cases[srv.activeCase].active.back().second = T;
  srv.activeCase = id;
  if (!id.empty()) srv.cases[id].active.push_back({T, FOREVER});
}
// late-rule.ts, line for line
static const int64_t MADE_SLACK = 15000, SWITCH_SLACK = 3000;
static int64_t lowerBound(const std::vector<Change> &s, int i, const std::string &id) {
  auto other = [&](const std::string &x) { return !x.empty() && x != id; };
  int64_t start = s[i].at;
  if (other(s[i].was)) return start - SWITCH_SLACK;
  for (int k = i - 1; k >= 0; k--) { if (other(s[k].is)) return start - SWITCH_SLACK; if (other(s[k].was)) return std::max(start - MADE_SLACK, std::min(s[k].at, start) - SWITCH_SLACK); }
  return start - MADE_SLACK;
}
static int64_t upperBound(const std::vector<Change> &s, int j, const std::string &id) {
  auto other = [&](const std::string &x) { return !x.empty() && x != id; };
  int64_t end = s[j].at;
  if (other(s[j].is)) return end + SWITCH_SLACK;
  for (int k = j + 1; k < (int)s.size(); k++) { if (other(s[k].was)) return end + SWITCH_SLACK; if (other(s[k].is)) return std::min(end + MADE_SLACK, s[k].at + SWITCH_SLACK); }
  return end + MADE_SLACK;
}
static bool wasActive(const std::string &id, int64_t made) {
  const std::vector<Change> &s = srv.history;
  for (int i = 0; i + 1 < (int)s.size(); i++) { if (s[i].is != id || s[i + 1].was != id || s[i + 1].at < s[i].at) continue; if (lowerBound(s, i, id) <= made && made <= upperBound(s, i + 1, id)) return true; }
  if (srv.activeCase != id) return false;
  int last = (int)s.size() - 1;
  if (last >= 0 && s[last].is == id) return made >= (s[last].at > S() ? S() - MADE_SLACK : lowerBound(s, last, id));
  return last < 0 || made >= std::min(s[last].at, S()) - SWITCH_SLACK;
}
static std::string judge(const std::string &caseId, int64_t t, int off) {
  bool ok = srv.newGw && srv.newApp ? wasActive(caseId, t + (int64_t)off * 60000) : caseId == srv.activeCase;   // an old gateway or an old app asks only: is it active now?
  if (!ok) return "case_closed";
  if (srv.cases[caseId].isSigned) return srv.newGw && srv.newApp ? "record_signed" : "The record was signed by Dr X, so nothing was stored.";
  return "";
}

// ---- the gateway ----
static std::string ackOk(uint32_t s, bool dup) { return "{\"type\":\"ack\",\"seq\":" + std::to_string(s) + ",\"ok\":true" + (dup ? ",\"dup\":true" : "") + "}"; }
static std::string ackErr(uint32_t s, const std::string &e, bool retry) { return "{\"type\":\"ack\",\"seq\":" + std::to_string(s) + ",\"ok\":false,\"error\":\"" + e + "\"" + (retry ? ",\"retry\":true" : "") + "}"; }
static std::string undoneMsg(uint32_t s, bool ok, const std::string &e, bool retry) { return "{\"type\":\"undone\",\"seq\":" + std::to_string(s) + ",\"ok\":" + (ok ? "true" : "false") + (e.empty() ? "" : ",\"error\":\"" + e + "\"") + (retry ? ",\"retry\":true" : "") + "}"; }
static const char *ERR = "{\"type\":\"error\",\"error\":\"That could not be done just now. Try again.\"}";
static std::string shaped(int kind, const std::string &answer, const std::string &again) {   // what reaches the knob after the work is done
  if (kind == B_STORE_RETRY) return again;
  if (kind == B_STORE_SILENT) return "";
  if (kind == B_STORE_ERROR) return ERR;
  if (kind == B_STORE_DROP) { srv.dropNow = true; return ""; }
  return answer;
}
static std::string doEntry(uint32_t seq, const std::string &caseId, const std::string &body, int64_t t, int off, int kind) {
  std::string again = ackErr(seq, "wait", true);
  if (kind == B_RETRY) return again;
  if (kind == B_SILENT) return "";
  if (kind == B_ERROR) return ERR;
  auto it = srv.rec.find(seq);
  if (it != srv.rec.end()) {
    Stored &r = it->second;
    if (r.caseId != caseId || r.body != body || r.t != t) { srv.reuse++; say("server: number " + std::to_string(seq) + " again with another content"); return ackErr(seq, "That entry number was already used for a different entry.", false); }
    return shaped(kind, ackOk(seq, true), again);
  }
  std::string no = judge(caseId, t, off);
  if (kind == B_REFUSE && no.empty()) no = "The server does not accept this entry.";
  if (!no.empty()) { say("server: entry " + std::to_string(seq) + " refused: " + no); std::string a = shaped(kind, ackErr(seq, no, false), again); if (a.find("retry") == std::string::npos && a.size() > 3 && a != ERR) srv.refusedBefore[seq]++; return a; }
  srv.rec[seq] = {caseId, body, t, off, S(), T, false, srv.newGw && srv.newApp};
  srv.lastSeq = std::max(srv.lastSeq, seq);
  say("server: entry " + std::to_string(seq) + " STORED in " + caseId);
  return shaped(kind, ackOk(seq, false), again);
}
static std::string doUndo(uint32_t seq, int kind) {
  std::string again = undoneMsg(seq, false, "wait", true);
  if (kind == B_RETRY) return again;
  if (kind == B_SILENT) return "";
  if (kind == B_ERROR) return ERR;
  auto it = srv.rec.find(seq);
  std::string no;
  if (it == srv.rec.end()) { srv.unknownUndo++; no = "That entry is not known."; }
  else {
    Stored &r = it->second; Case &c = srv.cases[r.caseId];
#ifndef UNDO_OLD_ORDER   // gateway 629e94e: first, does anything still stand? -DUNDO_OLD_ORDER: the order before it
    if (r.voided && srv.newGw) ; else
#endif
    if (r.caseId != srv.activeCase && !(srv.lastSeq == seq && S() - r.at >= 0 && S() - r.at <= 10000)) no = "case_closed";
    else if (r.voided) ;
    else if (c.isSigned) no = "The record is signed, so nothing was cancelled.";
    else { r.voided = true; say("server: entry " + std::to_string(seq) + " VOIDED"); }
  }
  if (!no.empty()) say("server: cancel of " + std::to_string(seq) + " refused: " + no);
  std::string a = shaped(kind, undoneMsg(seq, no.empty(), no, false), again);
  if (!no.empty() && a.find("\"undone\"") != std::string::npos && a.find("retry") == std::string::npos) srv.undoRefused[seq]++;
  return a;
}
static void sendTo(int conn, const std::string &json, int net) { if (json.empty()) return; int64_t at = T + net; if (!srv.wire.empty()) at = std::max(at, srv.wire.back().at); srv.wire.push_back({at, conn, json, srvOff}); }
static std::string kindOf(const std::string &json) { JsonDocument d; if (deserializeJson(d, json)) return ""; return d["type"] | ""; }
static void gatewayGets(int conn, const std::string &json) {
  Conn &c = srv.conns[conn]; std::string type = kindOf(json);
  if (type == "hello") {
    if (c.hello) { sendTo(conn, "{\"type\":\"error\",\"error\":\"That message is not allowed.\"}", 10); return; }
    c.hello = true; int net = srv.b.left > 0 ? srv.b.net : 10;
    sendTo(conn, "{\"type\":\"welcome\",\"now\":\"" + std::string(net::isoOf(S()).c_str()) + "\"}", net);
    c.told = srv.activeCase; c.toldAny = true; sendTo(conn, menuFrame(false), net + 5);
    return;
  }
  if (!c.hello) return;
  Behaviour b = srv.b; if (srv.b.left > 0) srv.b.left--; else b = Behaviour();
  if (type == "entry") {
    JsonDocument d; deserializeJson(d, json); uint32_t s = d["seq"] | (uint32_t)0; srv.firstSent.insert({s, T});
#ifndef OLDFW
    if (net::book.isHeld(s) && !(srv.newGw && srv.newApp)) heldToOld++;
#endif
  }
  c.in.push_back({json, b});
}
static void work(int conn, Conn &c) {
  Msg m = c.in.front(); JsonDocument d; deserializeJson(d, m.json); std::string type = d["type"] | "";
  uint32_t seq = d["seq"] | 0; int kind = m.b.kind;
  if (srv.poison && type != "menu") { int k = srv.poison(seq); if (k) kind = k; }
  std::string a;
  if (type == "menu") { srv.menus++; c.told = srv.activeCase; c.toldAny = true; a = kind == B_SILENT ? "" : kind == B_ERROR || kind == B_RETRY ? "{\"type\":\"error\",\"for\":\"menu\",\"error\":\"later\"}" : menuFrame(true); }
  else if (type == "entry") {
    srv.entries++;
    std::string caseId = d["caseId"] | "", body; serializeJson(d["body"], body); int64_t t = 0; net::parseIso(d["t"] | "", t);
    say("  -> entry " + std::to_string(seq) + " (" + BNAME[kind] + ")");
    a = doEntry(seq, caseId, body, t, srv.newGw ? (int)(d["off"] | 0) : 0, kind);
  } else if (type == "undo") { srv.undos++; say("  -> undo " + std::to_string(seq) + " (" + BNAME[kind] + ")"); a = doUndo(seq, kind); }
  sendTo(conn, a, m.b.net);
}
/** The gateway works through its messages; an old connection's messages are still worked on, their answers go nowhere. */
static void gatewayRuns(int liveConn) {
  for (auto it = srv.conns.begin(); it != srv.conns.end();) {
    Conn &c = it->second; int id = it->first;
    if (c.busy && T >= c.doneAt) { work(id, c); c.in.pop_front(); c.busy = false; if (srv.lockedBy == id) srv.lockedBy = 0; }
    if (!c.busy && !c.in.empty()) { bool lock = kindOf(c.in.front().json) != "menu"; if (!lock || !srv.lockedBy) { if (lock) srv.lockedBy = id; c.busy = true; c.doneAt = T + c.in.front().b.latency; } }
    if (id != liveConn && c.in.empty() && !c.busy) it = srv.conns.erase(it); else ++it;
  }
  if (T >= srv.followAt) {   // the follower: tells a knob when the active case is another one (every 2 s)
    srv.followAt = T + 2000; auto c = srv.conns.find(liveConn);
    if (c != srv.conns.end() && c->second.hello && c->second.toldAny && c->second.told != srv.activeCase) { c->second.told = srv.activeCase; sendTo(liveConn, menuFrame(false), 10); }
  }
}

// ---- the ws task and the socket ----
struct Socket { bool running = false, up = false, reachable = true; int64_t connectAt = 0; int conn = 0; } static sock;
static void sockDown() { if (!sock.up) return; sock.up = false; sock.conn++; net::wsEvent(WStype_DISCONNECTED, nullptr, 0); sock.connectAt = T + net::wsc.interval; say("socket down"); }
static void wsTaskStep() {
  net::Ctl c;
  while (net::ctlq && xQueueReceive(net::ctlq, &c, 0) == pdTRUE) {
    if (c.op == 1 || c.op == 2) { if (sock.running) sockDown(); sock.running = false; net::wsFlushTx(); }
    if (c.op == 1) { sock.running = true; net::wsFails = 0; net::wsc.setReconnectInterval(2000); sock.connectAt = T + 200; }
    if (c.op == 3 && sock.running) { sockDown(); net::wsFlushTx(); net::wsFails = 0; sock.connectAt = T + 200; }
    free(c.ca);
  }
  if (sock.running) {
    if (srv.dropNow || !sock.reachable || !WiFi.radio) sockDown();
    if (!sock.up && sock.reachable && WiFi.radio && T >= sock.connectAt) { sock.up = true; sock.conn++; net::wsEvent(WStype_CONNECTED, nullptr, 0); say("socket up"); }
    net::WsTx t;
    while (xQueueReceive(net::txq, &t, 0) == pdTRUE) { if (sock.up) gatewayGets(sock.conn, t.data); free(t.data); }
    if (net::curSlot) { free(net::curSlot); net::curSlot = nullptr; }
  }
  srv.dropNow = false;
  gatewayRuns(sock.up ? sock.conn : -1);
  while (!srv.wire.empty() && srv.wire.front().at <= T) {
    Reply r = srv.wire.front(); srv.wire.pop_front();
    if (sock.up && r.conn == sock.conn) { if (r.json.compare(0, 14, "{\"type\":\"menu\"") != 0 && r.json.find("no_case") == std::string::npos) say("  <- " + r.json.substr(0, 120)); readOff = r.off; net::wsEvent(WStype_TEXT, (uint8_t *)r.json.data(), r.json.size()); }
  }
}

// ---- power ----
static cursor::Tracker curTr;
static void resetRam() {
  wsq::WsEv e; while (net::rxr.pop(e)) free(e.data);
  if (net::txq) { net::WsTx t; while (xQueueReceive(net::txq, &t, 0) == pdTRUE) free(t.data); delete net::txq; }
  if (net::ctlq) { net::Ctl c; while (xQueueReceive(net::ctlq, &c, 0) == pdTRUE) free(c.ca); delete net::ctlq; }
  free(net::curSlot);
  using namespace net;
  mode = OFF; synced = false; offsetMs = 0; linkUp = welcomed = false; net::out = Req(); needMenu = false;
  nextMenuAt = lastSendAt = helloAt = bridgeAt = qCheckAt = 0; unknownCount = 0;
#ifndef OLDFW
  helloOpen = menuOpen = false; helloOpenAt = menuOpenAt = 0; paused = false; pauseAt = 0; late = false;
  cancels.clear(); cancels.shrink_to_fit(); cancelsDirty = importPending = false; cancelsTriedAt = 0;
  book = hold::Book(); lastCaseKey = "";
#else
  holdUntil = 0; undoOps.clear();
#endif
  rxFrame = lastNote = ""; cAcked = cRefused = cRetried = cMenus = cMenusDropped = cFrames = 0; wsc = WebSocketsClient(); ntpStarted = false; rxr = wsq::EvRing<16, MutexLock>();
  txq = ctlq = nullptr; wsTask = nullptr; curMu = nullptr; curSlot = nullptr; wsWant = wsStopPending = false; helloTries = 0; wifiNext = 0; wifiBackoff = 2000; ntpAt = wsFails = 0;
  caStore = gwHost = gwPath = ""; gwPort = 443; lastCaseNoted = ""; cands.clear(); candAt = 0; wst = W_IDLE; wstAt = 0; joinedSlot = gwSlot = 0; bads.clear(); wifiEvSet = false;
  menus[0] = Menu(); menus[1] = Menu(); curMenu = 0; ns = nav::State(); Q = Queue(); cfg = Preferences(); leds.clear(); curTr = cursor::Tracker();
}
static bool bootRealMenu = false;      // a stored /menu.json: a real menu before the first welcome
#ifndef OLDFW
#include "boot-cut.inc"                // the state-from-flash lines of setup()
#endif
/** setup() of knob.ino, the lines that matter. May be cut. */
static void bootOnce() {
  resetRam(); WiFi.joined = false; sock = Socket{false, false, sock.reachable, 0, sock.conn + 1};
  flash.on = true; bootT = T; hostMillis = millisAtBoot;
  cfg.begin("cfg", false);
  Q.begin();
  loadMenu(bootRealMenu ? menuJson("c1", "Case c1", false, false).c_str() : menuJson("demo:x", "Practice", false, true).c_str(), menus[0]);
#ifndef OLDFW
  startFromFlash();
#else
  ns = nav::initial(&menus[0], 0, (int)Q.seq());
#endif
  net::begin();
}
