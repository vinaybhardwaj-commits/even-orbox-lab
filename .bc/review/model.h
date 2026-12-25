// The world around the knob: true time, the gateway with the app, the ws task, power, and a person. The firmware is the real net.h, queue.h, hold.h, nav.h and feed() of knob.ino.
#pragma once
#include <algorithm>
#include <functional>
#include <vector>
#include <stddef.h>
#include <stdint.h>
#ifndef OLDFW                 // OLDFW: the firmware of 9f07869, before hold.h
#define class struct          // the review looks into hold::Book
#include "hold.h"
#undef class
#endif
#include "fw.h"
#include "net.h"

static int64_t T = 0, bootT = 0;       // true time (epoch ms) now, and at power on
static uint32_t millisAtBoot = 5;
static std::vector<std::string> *traceTo = nullptr;
static std::string serialText;
static std::string hhmmss(int64_t t) { char b[32]; int64_t s = (t / 1000) % 86400; snprintf(b, sizeof b, "%02d:%02d:%02d.%03d", (int)(s / 3600), (int)(s / 60 % 60), (int)(s % 60), (int)(t % 1000)); return b; }
static void say(const std::string &s) { if (traceTo) traceTo->push_back("  " + hhmmss(T) + " " + s); }

// ---- the server: gateway and app ----
static const int64_t FOREVER = INT64_MAX;
struct Case { std::string label; bool isSigned = false; std::vector<std::pair<int64_t, int64_t>> active; };
struct Stored { std::string caseId, body; int64_t t; int off; int64_t at; bool voided = false; };
struct Behaviour { int kind = 0, left = 0, latency = 30; bool decideLate = false; };
enum { B_NORMAL, B_RETRY, B_STORE_RETRY, B_STORE_SILENT, B_SILENT, B_ERROR, B_STORE_ERROR, B_REFUSE, B_STORE_DROP, B_KINDS };
static const char *BNAME[] = {"normal", "retry", "stored but retry", "stored, no answer", "no answer", "error frame", "stored, error frame", "refused with a sentence", "stored, link drops"};
struct Job { int64_t at; int conn; std::function<std::string()> run; };
struct Server {
  std::map<std::string, Case> cases;
  std::string activeCase;
  std::map<uint32_t, Stored> rec;
  std::vector<Job> jobs;
  Behaviour b;
  std::function<int(uint32_t)> poison;   // per number: a behaviour that never changes
  bool oldApp = false;                   // the app before this change: an entry goes into its case when that case is active now
  int unknownUndo = 0, reuse = 0; bool dropNow = false;
  std::vector<std::pair<uint32_t, std::string>> undoRefused;
  std::map<uint32_t, int> refusalDelivered;   // undo refusals that reached the knob
} static srv;

static std::string esc(const std::string &s) { std::string o; for (char c : s) { if (c == '"' || c == '\\') o += '\\'; o += c; } return o; }
static std::string menuJson(const std::string &id, const std::string &label, bool isSigned, bool demo) {
  std::string m = "{\"v\":2,\"vocab_version\":1,\"caseId\":\"" + id + "\",\"case\":{\"label\":\"" + esc(label) + "\"},\"signed\":" + (isSigned ? "true" : "false") + ",\"demo\":" + (demo ? "true" : "false") + ",\"offsets\":[0,2,5,10],\"home\":["
    "{\"kind\":\"section\",\"id\":\"drugs\",\"label\":\"Drugs\",\"icon\":\"pill\",\"children\":["
      "{\"kind\":\"entry\",\"id\":\"e1\",\"label\":\"Alpha\",\"line\":\"Alpha given\",\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"alpha\"}}},"
      "{\"kind\":\"entry\",\"id\":\"e2\",\"label\":\"Gamma\",\"line\":\"Gamma given\",\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"gamma\",\"dose\":12.5}}},"
      "{\"kind\":\"adjust\",\"id\":\"a1\",\"label\":\"Beta\",\"line_template\":\"Beta {v} mg\",\"field\":\"dose\",\"unit_label\":\"mg\",\"options\":[0.1,0.2,0.3,12.5],\"index\":1,\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"beta\",\"dose\":0.2}}}]},"
    "{\"kind\":\"section\",\"id\":\"loss\",\"label\":\"Blood loss\",\"icon\":\"droplet\",\"direct\":true,\"children\":[{\"kind\":\"adjust\",\"id\":\"bl\",\"label\":\"Blood loss\",\"line_template\":\"Blood loss {v} mL\",\"field\":\"volume_ml\",\"unit_label\":\"mL\",\"options\":[50,100,150,200],\"index\":0,\"body\":{\"entry\":{\"group\":\"loss\",\"entry\":\"blood\",\"volume_ml\":50}}}]},"
    "{\"kind\":\"section\",\"id\":\"case\",\"label\":\"Case\",\"icon\":\"clipboard-list\",\"children\":[{\"kind\":\"case\"},{\"kind\":\"last\"}]}]}";
  return m;
}
static std::string menuFrame() {
  if (srv.activeCase.empty()) return "{\"type\":\"no_case\"}";
  Case &c = srv.cases[srv.activeCase];
  return "{\"type\":\"menu\",\"menu\":" + menuJson(srv.activeCase, c.label, c.isSigned, false) + "}";
}
static void setActive(const std::string &id) {
  if (srv.activeCase == id) return;
  if (!srv.activeCase.empty()) srv.cases[srv.activeCase].active.back().second = T;
  srv.activeCase = id;
  if (!id.empty()) srv.cases[id].active.push_back({T, FOREVER});
}
/** The app's judgement (spec 1.2): "" when the entry may be stored. */
static std::string judge(const std::string &caseId, int64_t t, int off) {
  int64_t made = t + (int64_t)off * 60000;
  bool in = srv.oldApp && caseId == srv.activeCase;
  if (!srv.oldApp) for (auto &i : srv.cases[caseId].active) if (made >= i.first - 15000 && (i.second == FOREVER || made <= i.second + 15000)) in = true;
  if (!in) return "case_closed";
  if (srv.cases[caseId].isSigned) return "record_signed";
  return "";
}
static std::string ackOk(uint32_t s, bool dup) { return "{\"type\":\"ack\",\"seq\":" + std::to_string(s) + ",\"ok\":true" + (dup ? ",\"dup\":true" : "") + "}"; }
static std::string ackErr(uint32_t s, const std::string &e, bool retry) { return "{\"type\":\"ack\",\"seq\":" + std::to_string(s) + ",\"ok\":false,\"error\":\"" + e + "\"" + (retry ? ",\"retry\":true" : "") + "}"; }
static std::string undoneMsg(uint32_t s, bool ok, const std::string &e, bool retry) { return "{\"type\":\"undone\",\"seq\":" + std::to_string(s) + ",\"ok\":" + (ok ? "true" : "false") + (e.empty() ? "" : ",\"error\":\"" + e + "\"") + (retry ? ",\"retry\":true" : "") + "}"; }

static std::string doEntry(uint32_t seq, const std::string &caseId, const std::string &body, int64_t t, int off, int kind) {
  if (srv.rec.count(seq)) {
    Stored &r = srv.rec[seq];
    if (r.caseId != caseId || r.body != body || r.t != t) { srv.reuse++; say("server: number " + std::to_string(seq) + " again with another content"); }
    if (kind == B_RETRY || kind == B_STORE_RETRY) return ackErr(seq, "wait", true);
    if (kind == B_STORE_SILENT || kind == B_SILENT) return "";
    if (kind == B_ERROR || kind == B_STORE_ERROR) return "{\"type\":\"error\",\"error\":\"later\"}";
    if (kind == B_STORE_DROP) { srv.dropNow = true; return ""; }
    return ackOk(seq, true);
  }
  if (kind == B_RETRY) return ackErr(seq, "wait", true);
  if (kind == B_SILENT) return "";
  if (kind == B_ERROR) return "{\"type\":\"error\",\"error\":\"later\"}";
  std::string no = judge(caseId, t, off);
  if (kind == B_REFUSE && no.empty()) no = "The server does not accept this entry.";
  if (!no.empty()) { say("server: entry " + std::to_string(seq) + " refused: " + no); if (kind == B_STORE_SILENT) return ""; if (kind == B_STORE_DROP) { srv.dropNow = true; return ""; } return kind == B_STORE_RETRY ? ackErr(seq, "wait", true) : ackErr(seq, no, false); }
  srv.rec[seq] = {caseId, body, t, off, T};
  say("server: entry " + std::to_string(seq) + " STORED in " + caseId);
  if (kind == B_STORE_RETRY) return ackErr(seq, "wait", true);
  if (kind == B_STORE_SILENT) return "";
  if (kind == B_STORE_ERROR) return "{\"type\":\"error\",\"error\":\"later\"}";
  if (kind == B_STORE_DROP) { srv.dropNow = true; return ""; }
  return ackOk(seq, false);
}
static std::string doUndo(uint32_t seq, int kind) {
  if (kind == B_RETRY) return undoneMsg(seq, false, "wait", true);
  if (kind == B_SILENT) return "";
  if (kind == B_ERROR) return "{\"type\":\"error\",\"error\":\"later\"}";
  auto it = srv.rec.find(seq);
  std::string no;
  if (it == srv.rec.end()) { srv.unknownUndo++; no = "There is no such entry."; }
  else if (!it->second.voided) {
    Case &c = srv.cases[it->second.caseId];
    if (c.isSigned) no = "record_signed";
    else if (it->second.caseId != srv.activeCase && T - it->second.at > 10000) no = "case_closed";
  }
  if (no.empty()) { it->second.voided = true; say("server: entry " + std::to_string(seq) + " VOIDED"); }
  else { say("server: undo of " + std::to_string(seq) + " refused: " + no); }
  if (kind == B_STORE_RETRY) return undoneMsg(seq, false, "wait", true);
  if (kind == B_STORE_SILENT) return "";
  if (kind == B_STORE_ERROR) return "{\"type\":\"error\",\"error\":\"later\"}";
  if (kind == B_STORE_DROP) { srv.dropNow = true; return ""; }
  if (!no.empty()) srv.undoRefused.push_back({seq, no});
  return undoneMsg(seq, no.empty(), no, false);
}
static void serverGets(int conn, const char *json) {
  JsonDocument d; if (deserializeJson(d, json)) { say("server: unreadable frame"); return; }
  String type = d["type"] | "";
  if (type == "hello") {
    int lat = srv.b.left > 0 ? std::min(srv.b.latency, 1500) : 30;
    int64_t at = T + lat, now = T;
    srv.jobs.push_back({at, conn, [now]() { return "{\"type\":\"welcome\",\"now\":\"" + std::string(net::isoOf(now).c_str()) + "\"}"; }});
    srv.jobs.push_back({at + 5, conn, []() { return menuFrame(); }});
    return;
  }
  if (type == "menu") { srv.jobs.push_back({T + 20, conn, []() { return menuFrame(); }}); return; }
  uint32_t seq = d["seq"] | 0;
  Behaviour b = srv.b; if (srv.b.left > 0) srv.b.left--; else { b = Behaviour(); }
  if (srv.poison) { int k = srv.poison(seq); if (k) { b = Behaviour(); b.kind = k; } }
  if (type == "entry") {
    std::string caseId = d["caseId"] | "", body; serializeJson(d["body"], body);
    int64_t t = 0; net::parseIso(d["t"] | "", t); int off = d["off"] | 0;
    say("  -> entry " + std::to_string(seq) + " (" + BNAME[b.kind] + ", " + std::to_string(b.latency) + " ms)");
    if (b.decideLate) srv.jobs.push_back({T + b.latency, conn, [=]() { return doEntry(seq, caseId, body, t, off, b.kind); }});
    else { std::string a = doEntry(seq, caseId, body, t, off, b.kind); srv.jobs.push_back({T + b.latency, conn, [a]() { return a; }}); }
  } else if (type == "undo") {
    say("  -> undo " + std::to_string(seq) + " (" + BNAME[b.kind] + ", " + std::to_string(b.latency) + " ms)");
    if (b.decideLate) srv.jobs.push_back({T + b.latency, conn, [=]() { return doUndo(seq, b.kind); }});
    else { std::string a = doUndo(seq, b.kind); srv.jobs.push_back({T + b.latency, conn, [a]() { return a; }}); }
  }
}

// ---- the ws task and the socket ----
struct Socket { bool running = false, up = false, reachable = true; int64_t connectAt = 0; int conn = 0; } static sock;
static void sockDown() { if (!sock.up) return; sock.up = false; sock.conn++; net::wsEvent(WStype_DISCONNECTED, nullptr, 0); sock.connectAt = T + net::wsc.interval; say("socket down"); }
static bool isUndoRefusal(const std::string &a) { return a.find("\"undone\"") != std::string::npos && a.find("\"ok\":false") != std::string::npos && a.find("retry") == std::string::npos; }
static void wsTaskStep() {
  net::Ctl c;
  while (net::ctlq && xQueueReceive(net::ctlq, &c, 0) == pdTRUE) {
    if (c.op == 1 || c.op == 2) { if (sock.running) sockDown(); sock.running = false; net::wsFlushTx(); }
    if (c.op == 1) { sock.running = true; net::wsFails = 0; net::wsc.setReconnectInterval(2000); sock.connectAt = T + 200; }
    if (c.op == 3 && sock.running) { sockDown(); net::wsFlushTx(); net::wsFails = 0; sock.connectAt = T + 200; }
    free(c.ca);
  }
  if (!sock.running) return;
  if (srv.dropNow || !sock.reachable || !WiFi.radio) sockDown();
  srv.dropNow = false;
  if (!sock.up && sock.reachable && WiFi.radio && T >= sock.connectAt) { sock.up = true; sock.conn++; net::wsEvent(WStype_CONNECTED, nullptr, 0); say("socket up"); }
  net::WsTx t;
  while (xQueueReceive(net::txq, &t, 0) == pdTRUE) { if (sock.up) serverGets(sock.conn, t.data); free(t.data); }
  if (net::curSlot) { free(net::curSlot); net::curSlot = nullptr; }
  for (size_t i = 0; i < srv.jobs.size();) {
    if (srv.jobs[i].at > T) { i++; continue; }
    Job j = srv.jobs[i]; srv.jobs.erase(srv.jobs.begin() + i);
    std::string a = j.run();   // the app decides even when the socket is gone
    if (a.empty()) continue;
    if (sock.up && j.conn == sock.conn) {
      if (a.compare(0, 14, "{\"type\":\"menu\"") != 0 && a.find("no_case") == std::string::npos) say("  <- " + a.substr(0, 110));
      if (isUndoRefusal(a)) srv.refusalDelivered[(uint32_t)atol(a.c_str() + a.find("\"seq\":") + 6)]++;
      net::wsEvent(WStype_TEXT, (uint8_t *)a.data(), a.size());
    } else say("  (answer lost) " + a.substr(0, 90));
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
  nextMenuAt = lastSendAt = holdUntil = helloAt = bridgeAt = qCheckAt = 0; undoOps.clear(); undoOps.shrink_to_fit(); unknownCount = 0;
#ifndef OLDFW
  book = hold::Book(); lastCaseKey = "";
#endif
  rxFrame = lastNote = ""; cAcked = cRefused = cRetried = cMenus = cMenusDropped = cFrames = 0; wsc = WebSocketsClient(); ntpStarted = false; rxr = wsq::EvRing<16, MutexLock>();
  txq = ctlq = nullptr; wsTask = nullptr; curMu = nullptr; curSlot = nullptr; wsWant = wsStopPending = false; helloTries = 0; wifiNext = 0; wifiBackoff = 2000; ntpAt = wsFails = 0;
  caStore = gwHost = gwPath = ""; gwPort = 443; lastCaseNoted = ""; cands.clear(); candAt = 0; wst = W_IDLE; wstAt = 0; joinedSlot = gwSlot = 0; bads.clear(); wifiEvSet = false;
  menus[0] = Menu(); menus[1] = Menu(); curMenu = 0; ns = nav::State(); Q = Queue(); cfg = Preferences(); leds.clear(); curTr = cursor::Tracker();
}
static bool bootRealMenu = false;      // a stored /menu.json: a real menu before the first welcome
/** setup() of knob.ino, the lines that matter. May be cut. */
static void bootOnce() {
  resetRam(); WiFi.joined = false; sock = Socket{false, false, sock.reachable, 0, sock.conn + 1};
  flash.on = true; bootT = T; hostMillis = millisAtBoot;
  cfg.begin("cfg", false);
  Q.begin();
  loadMenu(bootRealMenu ? menuJson("c1", "Case c1", false, false).c_str() : menuJson("demo:x", "Practice", false, true).c_str(), menus[0]);
#ifndef OLDFW
  net::loadState();
  ns = nav::initial(&menus[0], TZ_MIN, (int)Q.seq(), net::restoreDone(TZ_MIN));
#else
  ns = nav::initial(&menus[0], 0, (int)Q.seq());
#endif
  net::begin();
}

// ---- the loop of knob.ino ----
struct Drawn { int kind = 0, seq = 0, result = 0; bool undoRefusal = false; } static drawn;
static Drawn lookAt() {
  Drawn d; d.kind = ns.mode.kind; d.result = ns.mode.result; d.undoRefusal = ns.mode.undoRefusal;
  bool bySeq = ns.mode.kind == nav::Mode::CANCEL;
#ifndef OLDFW
  bySeq = bySeq || ns.mode.kind == nav::Mode::HELD;
#endif
  d.seq = ns.mode.kind == nav::Mode::RESULT ? ns.mode.entrySeq : bySeq ? ns.mode.seq : 0;
  return d;
}
static std::map<uint32_t, int64_t> notUndoneShown;   // per number: how long "Not undone" was on the screen (0: it came and an input took it away before it was drawn)
static void iterate(uint32_t dt) {
  T += dt; hostMillis = millisAtBoot + (uint32_t)(T - bootT);
  wsTaskStep();
  nav::Input t; t.type = nav::Input::TICK; nav::step(ns, t, nowMs());
  if (drawn.kind == nav::Mode::RESULT && drawn.undoRefusal) notUndoneShown[(uint32_t)drawn.seq] += dt;
  drawn = lookAt();
  net::tick();
  if (ns.mode.kind == nav::Mode::RESULT && ns.mode.undoRefusal) notUndoneShown[(uint32_t)ns.mode.entrySeq] += 0;
  cursor::Cur cc = cursor::fromNav(ns); (void)cc;
  serialText.clear();
}
