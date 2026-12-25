// FW2b network layer: the knob-gateway protocol (spec section 5) over two transports.
//   serial: the same JSON frames over USB serial through tools/bridge.mjs (bench, no Wi-Fi).
//   wifi:   wss to the gateway, roots pinned (ISRG X1 + X2, or a CA set with `set ca`), host name verified, never insecure.
// One request is outstanding at a time, so replies match requests by order. No secret is printed.
#pragma once
#include "wsq.h"
#include "hold.h"
#include <WebSocketsClient.h>
#include <time.h>
#include <sys/time.h>
#include "roots.h"

namespace net {
enum Mode { OFF = 0, SERIAL_BR = 1, WIFI_WSS = 2 };
static Mode mode = OFF;
static bool synced = false;        // a welcome has set the clock since power-on
static int64_t offsetMs = 0;       // epoch ms minus uptimeMs(), valid when synced
static bool linkUp = false, welcomed = false;
/** millis() carried past its wrap at 49.7 days (the loop calls this far more often than that). */
static int64_t uptimeMs() {
  static uint32_t last = 0; static int64_t wrapped = 0;
  uint32_t m = millis();
  if (m < last) wrapped += 0x100000000LL;
  last = m;
  return wrapped + (int64_t)m;
}
}  // namespace net

/** The nav clock: epoch ms once synced, else uptime ms (the Result clock shows the real time after the first welcome). */
static int64_t nowMs() { return net::synced ? net::uptimeMs() + net::offsetMs : net::uptimeMs(); }

namespace net {
struct Req { char kind = 0; uint32_t seq = 0; String caseId; int navReq = 0; uint32_t sentAt = 0; };
static Req out;
static bool needMenu = false;
static uint32_t nextMenuAt = 0, lastSendAt = 0, helloAt = 0, bridgeAt = 0, qCheckAt = 0;
// The requests whose answers carry the time (F14): when the oldest one still unanswered on this link went out.
static bool helloOpen = false, menuOpen = false;
static uint32_t helloOpenAt = 0, menuOpenAt = 0;
static bool paused = false;        // the 3 s pause after a `retry`
static uint32_t pauseAt = 0;
static bool late = false;          // the gateway said on this link that the app judges an entry by the moment of its press
/** A cancel that waits, in /undos.json. `refused`: the server said no (`no` is its word); it stays until the knob has shown it (seen). */
struct Cancel { uint32_t seq = 0; String caseId, clock, line, label, no; bool refused = false; };
static std::vector<Cancel> cancels;
static bool cancelsDirty = false;  // the file could not be written: tried again every 5 s
static bool importPending = false; // the older /undo.json is merged in, and moved away once the new file is safe
static uint32_t cancelsTriedAt = 0;
static hold::Book book;             // which entries are held, due, stepped aside or were handed to the socket (RAM; held is also in the entry file)
static String lastCaseKey;          // active case and its signed state, to see them change
static int unknownCount = 0;
static String rxFrame;
static String lastNote;            // last plain line (no secrets), for `net status`
static uint32_t cAcked = 0, cRefused = 0, cRetried = 0, cMenus = 0, cMenusDropped = 0, cFrames = 0;
// wifi
static WebSocketsClient wsc;
static bool ntpStarted = false;
// The WebSocket client (TCP connect, TLS handshake, loop, send) runs in its own task, so a handshake or a dead relay never stalls the screen.
// Main and task meet only through queues: rxr (task to main, events), txq (main to task, frames), ctlq (main to task, start/stop/reconnect with the connect parameters copied in the message).
struct WsTx { char *data; };
struct MutexLock { SemaphoreHandle_t h = nullptr; void lock() { if (h) xSemaphoreTake(h, portMAX_DELAY); } void unlock() { if (h) xSemaphoreGive(h); } };
static wsq::EvRing<16, MutexLock> rxr;
static QueueHandle_t txq = nullptr, ctlq = nullptr;
static TaskHandle_t wsTask = nullptr;
// K1 cursor: one "latest cursor" slot (malloc'd JSON). The main loop replaces it, the ws task takes and sends it if the socket is up. Never queued, never stored.
static SemaphoreHandle_t curMu = nullptr;
static char *curSlot = nullptr;
struct Ctl { uint8_t op; int port; char host[96]; char path[160]; char *ca; };   // op 1 start (replaces any running client), 2 stop, 3 reconnect with the same parameters
static bool wsWant = false, wsStopPending = false;   // main loop only
static int helloTries = 0;
static uint32_t wifiNext = 0, wifiBackoff = 2000, ntpAt = 0, wsFails = 0;
static String caStore, gwHost, gwPath;
static int gwPort = 443;

static const uint32_t MIN_GAP_MS = 250;   // 4 messages per second at most (the gateway allows 5)
static const uint32_t REPLY_TIMEOUT_MS = 20000;
static const uint32_t MENU_EVERY_MS = 30000;
static const uint32_t PAUSE_MS = 3000;
static const uint32_t CANCELS_AGAIN_MS = 5000;
static const char *NO_CLOCK = "--:--";   // shown until a welcome has told the time

static void note(const String &s) { lastNote = s; Serial.printf("net: %s\n", s.c_str()); }

/** Local log line for refused entries and other events: LittleFS /log.txt, kept under 8 KB. No patient data, no secrets. */
static void logLine(const String &s) {
  File f = LittleFS.open("/log.txt", "a");
  if (!f) return;
  f.printf("%lld %s\n", (long long)nowMs(), s.c_str());
  size_t sz = f.size();
  f.close();
  if (sz > 8192) {
    File r = LittleFS.open("/log.txt", "r");
    r.seek(sz / 2);
    String tail = r.readString();
    r.close();
    File w = LittleFS.open("/log.txt", "w");
    w.print(tail);
    w.close();
  }
}

// ---- time helpers ----
static int64_t daysFromCivil(int y, int m, int d) {
  y -= m <= 2; int64_t era = (y >= 0 ? y : y - 399) / 400; unsigned yoe = (unsigned)(y - era * 400);
  unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1; unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + (int64_t)doe - 719468;
}
static bool parseIso(const char *s, int64_t &ms) {
  int Y, M, D, h, mi, se, n = 0;
  if (sscanf(s, "%d-%d-%dT%d:%d:%d%n", &Y, &M, &D, &h, &mi, &se, &n) != 6) return false;
  int frac = 0;
  if (s[n] == '.') { int digits = 0; int i = n + 1; while (s[i] >= '0' && s[i] <= '9' && digits < 3) { frac = frac * 10 + (s[i] - '0'); digits++; i++; } while (digits++ < 3) frac *= 10; }
  ms = (daysFromCivil(Y, M, D) * 86400LL + h * 3600 + mi * 60 + se) * 1000LL + frac;
  return true;
}
static String isoOf(int64_t ms) {
  time_t secs = (time_t)(ms / 1000); struct tm tmv; gmtime_r(&secs, &tmv);
  char b[40]; snprintf(b, sizeof b, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday, tmv.tm_hour, tmv.tm_min, tmv.tm_sec, (int)(ms % 1000));
  return String(b);
}
static time_t buildEpoch() {
  static const char *mon = "JanFebMarAprMayJunJulAugSepOctNovDec";
  char m[4] = {__DATE__[0], __DATE__[1], __DATE__[2], 0}; int D = atoi(__DATE__ + 4), Y = atoi(__DATE__ + 7), h = 0, mi = 0, se = 0;
  sscanf(__TIME__, "%d:%d:%d", &h, &mi, &se);
  int M = (int)((strstr(mon, m) - mon) / 3) + 1;
  return (time_t)(daysFromCivil(Y, M, D) * 86400LL + h * 3600 + mi * 60 + se);
}

// ---- unknown-time entries ----
static const char *UNKNOWN_WHY = "time unknown";
static bool demoEntry(JsonDocument &d) { return String((const char *)(d["caseId"] | "")).startsWith("demo:"); }
static void countUnknown() {
  std::vector<uint32_t> v; Q.seqs(v); int c = 0;
  for (uint32_t s : v) { JsonDocument d; if (Q.get(s, d) && (d["unk"] | false)) c++; }
  unknownCount = c;
}
/** An entry that cannot be placed in time is held with that reason and never sent; a person can remove it. */
static void markUnknown(JsonDocument &d) { d["unk"] = true; d["held"] = true; d["why"] = UNKNOWN_WHY; }
/** At boot: an entry from an earlier power-on with no absolute time cannot be placed in time: mark it, never send it. */
static void markOldUnknown() {
  std::vector<uint32_t> v; Q.seqs(v);
  for (uint32_t s : v) {
    JsonDocument d; if (!Q.get(s, d)) continue;
    bool unk = d["unk"] | false;
    if (!unk && !d["t_ms"].is<long long>() && (d["boot"] | (uint32_t)0) != Q.bootId) { markUnknown(d); Q.put(s, d); logLine(String("seq ") + s + " time unknown (power was lost before a welcome)"); }
    else if (unk && !(d["held"] | false)) { markUnknown(d); Q.put(s, d); }  // marked by older firmware
  }
}
/** At boot: what the flash says about each entry. */
static void loadBook() {
  std::vector<uint32_t> v; Q.seqs(v);
  for (uint32_t s : v) {
    JsonDocument d;
    if (!Q.get(s, d)) { book.hold(s, millis()); book.never(s); continue; }  // unreadable: shown as held, never sent
    if (demoEntry(d)) { book.never(s); continue; }
    if (d["held"] | false) book.hold(s, millis());
    if (d["unk"] | false) book.never(s);
    else book.markSent(s);  // restored from flash: an earlier power-on may have sent it, until a refusal says otherwise
  }
}

// ---- cancels that wait ----
static Cancel *findCancel(uint32_t s) { for (auto &c : cancels) if (c.seq == s) return &c; return nullptr; }
static bool undoWaits(uint32_t s) { Cancel *c = findCancel(s); return c && !c->refused; }
/** The whole list, written like an entry file. When that fails it is tried again every 5 s (tick). */
static void saveCancels() {
  JsonDocument d; JsonArray a = d.to<JsonArray>();
  for (auto &c : cancels) {
    JsonObject o = a.add<JsonObject>();
    o["seq"] = c.seq; o["clock"] = c.clock; o["line"] = c.line; o["label"] = c.label; o["caseId"] = c.caseId;
    if (c.refused) o["no"] = c.no;
  }
  cancelsDirty = !writeWholeFile(Queue::TMP, "/undos.json", d);
  cancelsTriedAt = millis();
  if (!cancelsDirty && importPending) importPending = !LittleFS.rename("/undo.json", "/undo.old");
}
static void loadCancels() {
  cancels.clear(); cancelsDirty = false; importPending = false;
  File f = LittleFS.open("/undos.json", "r");
  if (f) {
    JsonDocument d;
    if (!deserializeJson(d, f)) for (JsonObject o : d.as<JsonArray>()) {
      Cancel c; c.seq = o["seq"] | (uint32_t)0; c.clock = (const char *)(o["clock"] | NO_CLOCK); c.line = (const char *)(o["line"] | "");
      c.label = (const char *)(o["label"] | ""); c.caseId = (const char *)(o["caseId"] | "");
      c.refused = !o["no"].isNull(); c.no = (const char *)(o["no"] | "");
      if (c.seq && !findCancel(c.seq)) cancels.push_back(c);
    }
    f.close();
  }
  File old = LittleFS.open("/undo.json", "r");   // numbers only, written by older firmware
  if (!old) return;
  JsonDocument d;
  if (!deserializeJson(d, old)) for (JsonVariant v : d.as<JsonArray>()) {
    Cancel c; c.seq = (uint32_t)v.as<unsigned long>(); c.line = "An entry"; c.clock = NO_CLOCK;
    if (c.seq && !findCancel(c.seq)) cancels.push_back(c);
  }
  old.close();
  importPending = true;
  saveCancels();
}
static void dropCancel(uint32_t s) {
  for (size_t i = 0; i < cancels.size(); i++) if (cancels[i].seq == s) { cancels.erase(cancels.begin() + i); saveCancels(); return; }
}
/** The knob has shown a refused cancel (nav's `seen`): it goes. */
static void seen(uint32_t s) { Cancel *c = findCancel(s); if (c && c->refused) dropCancel(s); }
/** nav emitted undo (or Remove on a held entry): hold::undoAct decides. An entry the server may have seen stays until its answer, then the undo goes out. */
static void retryHeld(uint32_t seq);
static void feedNav(const nav::Input &in);
/** A cancel is done with no help from the server: nav drops the row. */
static void cancelledHere(uint32_t seq) { nav::Input u; u.type = nav::Input::UNDO_ACK; u.seq = seq; u.ok = true; feedNav(u); }
/** Keeps what the knob knows about the entry with the cancel, for the screen that may have to say that it was not undone. */
static void queueCancel(uint32_t seq, JsonDocument *entry) {
  Cancel *have = findCancel(seq);
  if (have && !have->refused) return;
  Cancel c; c.seq = seq; c.line = "An entry"; c.clock = NO_CLOCK;
  if (entry) { c.caseId = (const char *)((*entry)["caseId"] | ""); c.line = (const char *)((*entry)["line"] | ""); c.label = (const char *)((*entry)["label"] | ""); }
  if (entry && (*entry)["t_ms"].is<long long>()) c.clock = nav::clockOf((*entry)["t_ms"].as<long long>(), ns.tzMin);
  for (auto &dn : ns.done) if (dn.seq == (int)seq) { c.caseId = dn.caseId; c.line = dn.line; c.label = dn.label; c.clock = dn.clock; break; }
  if (have) *have = c; else cancels.push_back(c);
  book.answered(seq);
  saveCancels();
}
static void undoReq(uint32_t seq) {
  JsonDocument d;
  bool exists = Q.has(seq), got = exists && Q.get(seq, d);
  bool held = book.isHeld(seq);
  if (exists && !got && !book.isStored(seq)) {  // F10: cut short while it was first written. Nobody can tell what a cancel would hit, so nobody is asked.
    if (Q.remove(seq)) { book.forget(seq); logLine(String("seq ") + seq + " removed on the knob (could not be read)"); }
    else logLine(String("seq ") + seq + " could not be read or deleted");
    dropCancel(seq);
    cancelledHere(seq);
    return;
  }
  bool never = !book.isStored(seq) && (got ? (book.isNever(seq) || (d["unk"] | false) || demoEntry(d)) : (!exists && book.isNever(seq)));
  if (hold::undoAct(never, exists && got, out.kind == 'E' && out.seq == seq, book.wasSent(seq), held) == hold::DELETE_LOCAL) {
    if (exists && !Q.remove(seq)) {  // the file stays: the cancel is queued, so the entry cannot come back
      queueCancel(seq, got ? &d : nullptr);
      logLine(String("seq ") + seq + " could not be deleted, cancel queued");
      return;
    }
    book.forget(seq); dropCancel(seq);
    logLine(String("seq ") + seq + (held ? " removed on the knob (not sent)" : " undone before it was sent"));
    Serial.printf("UNDO local seq=%u (%s, removed from the queue)\n", (unsigned)seq, held ? "held" : "unsent");
    cancelledHere(seq);
    return;
  }
  if (undoWaits(seq)) return;
  queueCancel(seq, got ? &d : nullptr);
  if (held) retryHeld(seq);  // its next answer decides
  Serial.printf("UNDO queued seq=%u (sent: asks the gateway)\n", (unsigned)seq);
}
/** A person opened the held screen of this entry: try it again. */
static void retryHeld(uint32_t seq) { book.due(seq); qCheckAt = 0; }
/** After a step of nav from a person's input. `was`: the screen before it. When the held screen has just opened, its entry is tried once more. */
static void heldOpened(nav::Mode::Kind was) { if (was != nav::Mode::HELD && ns.mode.kind == nav::Mode::HELD) retryHeld(ns.mode.seq); }

// ---- transport ----
static bool sendFrame(const String &json) {
  lastSendAt = millis();
  if (mode == SERIAL_BR) { Serial.print(">>"); Serial.println(json); return true; }
  if (mode == WIFI_WSS) {
    if (!linkUp || !txq) return false;
    char *d = strdup(json.c_str()); if (!d) return false;
    WsTx t{d};
    if (xQueueSend(txq, &t, 0) != pdTRUE) { free(d); return false; }
    return true;
  }
  return false;
}
static void sendHello() {
  String dev = cfg.getString("name", ""), tok = cfg.getString("token", "");
  // Serial bridge: the bridge host adds the token from its own file, so no token is ever written to the serial line (a logger may read it).
  // Wi-Fi: the token travels inside the TLS connection only. It is never printed.
  JsonDocument d; d["type"] = "hello"; d["device"] = dev; if (mode == WIFI_WSS) d["token"] = tok; d["fw"] = FW_VERSION;
  String s; serializeJson(d, s);
  sendFrame(s);
  helloAt = millis(); helloTries++;
  if (!helloOpen) { helloOpen = true; helloOpenAt = helloAt; }
}
static void linkDown(const char *why) {
  if (linkUp || welcomed) note(String("link down: ") + why);
  linkUp = false; welcomed = false; late = false; out.kind = 0; helloOpen = false; menuOpen = false;
}

// ---- protocol ----
static void feedNav(const nav::Input &in) { nav::step(ns, in, nowMs()); }

/** The clock of one entry, in its row in Last and on its Result screen. */
static void setClock(uint32_t seq, const String &clock) {
  for (auto &dn : ns.done) if (dn.seq == (int)seq) dn.clock = clock;
  Cancel *c = findCancel(seq); if (c && c->clock != clock) { c->clock = clock; saveCancels(); }
  if (ns.mode.kind == nav::Mode::RESULT && ns.mode.entrySeq == (int)seq) ns.mode.clock = clock;
}
/** Gives the queued entry `s` (in `d`) its time, when it has none. True: the time is in its file now. */
static bool assignTime(uint32_t s, JsonDocument &d) {
  if (d["t_ms"].is<long long>() || (d["unk"] | false)) return false;
  if ((d["boot"] | (uint32_t)0) == Q.bootId) {
    // The press was (millis() - up_ms) ago, which holds across a wrap of millis().
    long long t = (long long)nowMs() - (long long)(uint32_t)(millis() - (d["up_ms"] | (uint32_t)0)) - (long long)(d["off"] | 0) * 60000LL;
    d["t_ms"] = t; d["clock"] = true;
    bool written = Q.put(s, d);
    setClock(s, nav::clockOf(t, ns.tzMin));
    return written;
  }
  markUnknown(d); Q.put(s, d); book.hold(s, millis()); book.never(s);
  nav::Input a; a.type = nav::Input::ACK; a.seq = s; a.ok = false; a.error = UNKNOWN_WHY; feedNav(a);
  return false;
}
static void assignTimes() {
  std::vector<uint32_t> v; Q.seqs(v);
  for (uint32_t s : v) { JsonDocument d; if (Q.get(s, d)) assignTime(s, d); }
}
/** The nav time base moved by `delta`: every open time window moves with it (Result, notice, the armed second tap,
 *  the held screen's `since`), and the time of the last input of the hands. */
static void shiftWindows(int64_t delta) {
  if (ns.hasHand) ns.hand += delta;   // the last input of the hands: on every screen
  if (ns.mode.kind == nav::Mode::HELD && ns.mode.arm) ns.mode.arm += delta;
  if (ns.mode.kind == nav::Mode::HELD && ns.mode.hasSince) ns.mode.since += delta;
  if (ns.mode.kind != nav::Mode::RESULT && ns.mode.kind != nav::Mode::NOTICE) return;
  ns.mode.until += delta;
  if (ns.mode.arm) ns.mode.arm += delta;
}

/** The server's time `ms`, read between the request that went out at millis() == `askedAt` and now (F14). So the true offset lies from `low` to `high`.
 *  The first time takes `high`: a clock that is behind can put a press made just after a change of case into the case before, one that is ahead can only be
 *  refused. Later the offset moves only when it is more than 1 s outside, to the nearer end, and every open window with it. */
static void takeTime(int64_t ms, uint32_t askedAt) {
  int64_t low = ms - uptimeMs(), high = low + (uint32_t)(millis() - askedAt);
  int64_t want = !synced ? high : offsetMs < low - 1000 ? low : offsetMs > high + 1000 ? high : offsetMs;
  if (synced && want == offsetMs) return;
  int64_t before = nowMs();   // before the first: uptime ms
  offsetMs = want;
  synced = true;
  shiftWindows(nowMs() - before);
}
/** A `menu` or `no_case` frame: only an answer to the knob's own request has `now`; a push changes nothing. */
static void menuTime(JsonDocument &doc) {
  int64_t ms;
  if (!parseIso(doc["now"] | "", ms)) return;
  if (out.kind == 'M' && menuOpen) takeTime(ms, menuOpenAt);
  menuOpen = false;
}

static void onWelcome(JsonDocument &doc) {
  int64_t ms;
  if (!parseIso(doc["now"] | "", ms)) { note("welcome without a usable time"); return; }
  bool first = !synced;
  if (helloOpen || first) takeTime(ms, helloOpen ? helloOpenAt : millis());   // a later one that answers no hello changes nothing
  helloOpen = false;
  if (first) assignTimes();
  book.dueAll();
  welcomed = true; helloTries = 0; needMenu = true; nextMenuAt = millis() + MENU_EVERY_MS;
  note("welcome, clock set");
  // Linked, but the gateway has not told this knob its case yet: the baked demo menu must not show or store. The gateway pushes a menu or no_case right after the welcome.
  if (ns.menu->demo) { nav::Input c; c.type = nav::Input::NO_CASE; feedNav(c); }
}

/** Install the menu the gateway pushed (or answered): the menu of this knob's OT's active case. nav handles a case change (drops an open Confirm or Offset, shows "Case changed"). */
static String lastCaseNoted;
/** A change of the active case or of its signed state makes every held entry due. */
static void caseSeen(const String &key) {
  if (lastCaseKey.length() && key != lastCaseKey) book.dueAll();
  lastCaseKey = key;
}
static void adoptMenu(JsonDocument &doc) {
  int nxt = 1 - curMenu;
  if (!loadMenuVar(doc["menu"], menus[nxt])) { note("menu refused (could not be read)"); cMenusDropped++; return; }
  if (menus[nxt].demo || menus[nxt].caseId.startsWith("demo:")) { note("menu refused (a demo menu is never taken from the gateway)"); cMenusDropped++; return; }
  nav::Input m; m.type = nav::Input::MENU; m.menu = &menus[nxt];
  feedNav(m);
  if (ns.menu == &menus[nxt]) {
    curMenu = nxt; cMenus++;
    caseSeen(menus[nxt].caseId + (menus[nxt].signedRec ? "|signed" : ""));
    if (menus[nxt].caseId != lastCaseNoted) { lastCaseNoted = menus[nxt].caseId; note(String("active case: ") + menus[nxt].caseLabel); }
  } else { cMenusDropped++; Serial.println("net: menu dropped by nav"); }
}

/** A final refusal: the entry stays in flash, held, with the server's reason. Red ring and log line the first time only. */
static void refused(uint32_t seq, const String &err) {
  if (undoWaits(seq)) {  // a person already undid it, and the server does not have it: nothing to keep and nothing to show
    if (Q.has(seq) && !Q.remove(seq)) { book.refused(seq, millis()); return; }  // tried again with the next refusal
    dropCancel(seq); book.forget(seq);
    cancelledHere(seq);
    logLine(String("seq ") + seq + " refused after it was undone, removed");
    Serial.printf("ACK seq=%u REFUSED after an undo, removed\n", (unsigned)seq);
    return;
  }
  if (!Q.has(seq)) { Serial.printf("ACK seq=%u refused, no entry here: %s\n", (unsigned)seq, err.c_str()); return; }
  bool first = !book.isHeld(seq);
  JsonDocument d;
  // A held entry is refused again every 10 minutes: the file is written only when the mark or the reason changes.
  if (Q.get(seq, d) && !((d["held"] | false) && err == (const char *)(d["why"] | ""))) { d["held"] = true; d["why"] = err; if (!Q.put(seq, d)) logLine(String("seq ") + seq + " held mark not written"); }
  book.refused(seq, millis());
  nav::Input a; a.type = nav::Input::ACK; a.seq = seq; a.ok = false; a.error = err; feedNav(a);
  if (first) { cRefused++; needMenu = true; logLine(String("seq ") + seq + " refused, held: " + nav::reasonOf(err)); ledFlash(3); }
  Serial.printf("ACK seq=%u REFUSED, held: %s\n", (unsigned)seq, err.c_str());
}
static void pauseAfterRetry() { paused = true; pauseAt = millis(); }
static void onAck(JsonDocument &doc) {
  uint32_t seq = doc["seq"] | 0;
  bool ok = doc["ok"] | false, retry = doc["retry"] | false;
  String err = doc["error"] | "";
  if (out.kind == 'E' && out.seq == seq) out.kind = 0;
  if (ok) {
    bool left = !Q.remove(seq) && Q.has(seq);
    book.forget(seq); cAcked++; needMenu = true;
    if (left) { book.stored(seq); logLine(String("seq ") + seq + " stored, its file could not be deleted"); }  // else it would be sent for ever
    nav::Input a; a.type = nav::Input::ACK; a.seq = seq; a.ok = true; feedNav(a);
    ledFlash(1);
    Serial.printf("ACK seq=%u ok%s\n", (unsigned)seq, (doc["dup"] | false) ? " dup" : "");
  } else if (retry) {
    cRetried++; pauseAfterRetry();
    book.retried(seq, millis());
    Serial.printf("ACK seq=%u retry (kept in the queue): %s\n", (unsigned)seq, err.c_str());
  } else refused(seq, err);
}
static void onUndone(JsonDocument &doc) {
  uint32_t seq = doc["seq"] | 0;
  bool ok = doc["ok"] | false, retry = doc["retry"] | false;
  String err = doc["error"] | "";
  if (out.kind == 'U' && out.seq == seq) out.kind = 0;
  if (!ok && retry) { pauseAfterRetry(); book.retried(seq, millis()); Serial.printf("UNDONE seq=%u retry: %s\n", (unsigned)seq, err.c_str()); return; }
  book.answered(seq); needMenu = true;
  Cancel *c = findCancel(seq);
  if (ok) {
    dropCancel(seq);
    if (book.isStored(seq) && Q.remove(seq)) book.forget(seq);  // tried once more: a file that stays is sent again after a restart
  } else if (c) { c->refused = true; c->no = err; saveCancels(); }  // kept until the knob has shown it
  nav::Input u; u.type = nav::Input::UNDO_ACK; u.seq = seq; u.ok = ok; u.error = err; feedNav(u);
  if (!ok) { logLine(String("seq ") + seq + " undo refused: " + err); ledFlash(3); }
  if (ok) Serial.printf("UNDONE seq=%u ok\n", (unsigned)seq); else Serial.printf("UNDONE seq=%u REFUSED: %s\n", (unsigned)seq, err.c_str());
}

static void onFrame(const char *txt) {
  cFrames++;
  JsonDocument doc;
  if (deserializeJson(doc, txt, DeserializationOption::NestingLimit(40))) { note("a frame could not be read"); return; }
  String type = doc["type"] | "";
  if (type == "welcome") onWelcome(doc);
  else if (type == "menu") {
    menuTime(doc);
    if (out.kind == 'M') out.kind = 0;
    late = doc["late"] | false;
    adoptMenu(doc);
  } else if (type == "no_case") {
    menuTime(doc);
    if (out.kind == 'M') out.kind = 0;
    nav::Input c; c.type = nav::Input::NO_CASE; feedNav(c);
    caseSeen("-");
    if (lastCaseNoted != "-") { lastCaseNoted = "-"; note("no active case for this knob"); }
  } else if (type == "ack") onAck(doc);
  else if (type == "undone") onUndone(doc);
  else if (type == "error") {
    String err = doc["error"] | "", f = doc["for"] | "";
    Serial.printf("net: gateway error%s%s: %s\n", f.length() ? " for " : "", f.c_str(), err.c_str());
    if (out.kind == 'E' || out.kind == 'U') {  // counts as a retry, so no single entry or undo can block the ones behind it for good
      if (!f.length()) pauseAfterRetry();
      book.retried(out.seq, millis());
    }
    if (f == "menu") menuOpen = false;
    if (out.kind) out.kind = 0;
  }
}

/** False when the socket did not take the frame: nothing waits for a reply, and nothing counts as sent or tried. */
static bool sendReq(char kind, uint32_t seq, const String &caseId, int navReq, const String &json) {
  out.kind = kind; out.seq = seq; out.caseId = caseId; out.navReq = navReq; out.sentAt = millis();
  if (sendFrame(json)) return true;
  out.kind = 0;
  return false;
}

/** Sends the next entry or cancel (hold.h chooses, from RAM; `aside`: what goes once a minute). False when there is nothing to send. */
static bool sendNext(uint32_t now, bool aside) {
  std::vector<uint32_t> v, u; Q.seqs(v);
  for (auto &c : cancels) if (!c.refused) u.push_back(c.seq);
  for (;;) {  // every entry that cannot be sent is taken out of the choice, so this ends
    hold::Pick p = book.next(v, u, now, late, aside);
    if (p.kind == hold::NONE) return false;
    if (!aside && book.failedTries(p.seq) && (int32_t)(now - nextMenuAt) >= 60000) return false;   // a menu request a minute late goes before what has failed
    uint32_t s = p.seq;
    JsonDocument m; String js;
    if (p.kind == hold::UNDO) {
      m["type"] = "undo"; m["seq"] = s; serializeJson(m, js);
      Serial.printf("SEND undo seq=%u\n", (unsigned)s);
      sendReq('U', s, "", 0, js); return true;
    }
    JsonDocument d;
    if (!Q.get(s, d)) { book.later(s, now); continue; }
    if ((d["unk"] | false) || demoEntry(d)) { book.never(s); continue; }  // nothing from the demo menu is ever sent
    // No time: the flash took no writes at the first welcome. It gets one when its turn comes; only this file is opened.
    if (!d["t_ms"].is<long long>() && !(synced && assignTime(s, d))) { book.later(s, now); continue; }
    m["type"] = "entry"; m["seq"] = s; m["caseId"] = d["caseId"]; m["t"] = isoOf(d["t_ms"].as<long long>()); m["off"] = d["off"] | 0; m["body"] = d["body"];
    serializeJson(m, js);
    Serial.printf("SEND entry seq=%u\n", (unsigned)s);
    if (sendReq('E', s, "", 0, js)) book.markSent(s);
    return true;
  }
}

static void tickProtocol(uint32_t now) {
  if (!welcomed) return;
  if (out.kind && now - out.sentAt > REPLY_TIMEOUT_MS) {
    Serial.println("net: no reply in 20 s, will resend");
    if (out.kind == 'E' || out.kind == 'U') book.retried(out.seq, now);  // counts as a retry
    out.kind = 0;
  }
  if (paused && now - pauseAt >= PAUSE_MS) paused = false;
  if (out.kind || paused || now - lastSendAt < MIN_GAP_MS) return;
  if (now - qCheckAt < 200) return;
  qCheckAt = now;
  if (sendNext(now, false)) return;
  if (needMenu || (int32_t)(now - nextMenuAt) >= 0) {
    nextMenuAt = now + MENU_EVERY_MS;
    needMenu = !sendReq('M', 0, "", 0, "{\"type\":\"menu\"}");  // the gateway answers with the menu of this knob's active case, or no_case
    if (!needMenu && !menuOpen) { menuOpen = true; menuOpenAt = out.sentAt; }
    return;
  }
  sendNext(now, true);
}

// ---- what a press does on the knob ----
/** The entries still on the knob, newest first, for nav::initial: waiting ones as queued, held ones with their reason, one with an undo waiting as undone,
 *  and a cancel whose entry has left the queue (undone while it waits). */
static std::vector<nav::Done> restoreDone(int tzMin) {
  std::vector<uint32_t> v; Q.seqs(v);
  std::vector<nav::Done> r;
  for (uint32_t s : v) {
    JsonDocument d;
    nav::Done x;
    x.seq = (int)s;
    if (!Q.get(s, d)) { x.line = "An entry that cannot be read"; x.clock = NO_CLOCK; x.status = 3; x.error = "cannot be read"; }
    else {
      if (demoEntry(d)) continue;
      x.caseId = (const char *)(d["caseId"] | ""); x.line = (const char *)(d["line"] | ""); x.label = (const char *)(d["label"] | "");
      x.clock = d["t_ms"].is<long long>() ? nav::clockOf(d["t_ms"].as<long long>(), tzMin) : String(NO_CLOCK);
      x.status = (d["held"] | false) ? 3 : 0;
      x.error = (const char *)(d["why"] | "");
    }
    x.undone = undoWaits(s);
    Cancel *c = findCancel(s);
    if (c && c->refused) { x.hasStands = true; x.stands = nav::reasonOf(c->no); }
    r.push_back(x);
  }
  for (auto &c : cancels) {
    if (std::binary_search(v.begin(), v.end(), c.seq)) continue;
    nav::Done x;
    x.seq = (int)c.seq; x.caseId = c.caseId; x.line = c.line; x.label = c.label; x.clock = c.clock; x.status = 1; x.undone = !c.refused;
    if (c.refused) { x.hasStands = true; x.stands = nav::reasonOf(c.no); }
    r.push_back(x);
  }
  std::sort(r.begin(), r.end(), [](const nav::Done &a, const nav::Done &b) { return a.seq > b.seq; });
  return r;
}
/** nav's store effect: write the entry to the queue. */
static void storeEffect(const nav::Effect &e) {
  if (nav::demoStore(e)) {  // the practice menu shown before the first link: nothing is stored or sent, and the screen says so
    for (size_t i = 0; i < ns.done.size(); i++) if (ns.done[i].seq == e.seq) { ns.done.erase(ns.done.begin() + i); break; }
    nav::Mode m; m.kind = nav::Mode::RESULT; m.result = 2; m.line = "No link yet. Nothing was stored."; m.entrySeq = e.seq; m.until = nowMs() + nav::RESULT_MS;
    ns.mode = m;
    Serial.printf("STORE seq=%d demo, not queued off=%d line=\"%s\"\n", e.seq, e.t_offset_min, e.line.c_str());
    ledFlash(3);
    return;
  }
  String label;
  for (auto &dn : ns.done) if (dn.seq == e.seq) label = dn.label;
  // The number counter is committed before the entry file is written; it only grows.
  bool ok = (uint32_t)e.seq <= Q.seq() || Q.p.putUInt("seq", e.seq) > 0;
  ok = ok && Q.push(e.seq, e.caseId, e.body, e.line, e.t_offset_min, millis(), synced ? (long long)(nowMs() - (int64_t)e.t_offset_min * 60000) : 0LL, label);
  Serial.printf("STORE seq=%d ok=%d off=%d line=\"%s\"\n", e.seq, ok, e.t_offset_min, e.line.c_str());
  if (ok) {
    if (!synced) setClock(e.seq, NO_CLOCK);
    qCheckAt = 0; ledFlash(2);
    return;
  }
  // Not kept: no row in Last, and the Result says so.
  for (size_t i = 0; i < ns.done.size(); i++) if (ns.done[i].seq == e.seq) { ns.done.erase(ns.done.begin() + i); break; }
  nav::Mode m; m.kind = nav::Mode::RESULT; m.result = 2; m.line = "The knob could not keep it. Enter it again."; m.entrySeq = e.seq; m.until = nowMs() + nav::RESULT_MS;
  ns.mode = m;
  logLine(String("seq ") + e.seq + " could not be written, not kept");
  ledFlash(3);
}

static void kick() { qCheckAt = 0; }

// ---- serial transport lines from the bridge ----
static void serialLine(const String &l) {
  if (l.startsWith("@@bridge")) { bridgeAt = millis(); return; }
  if (l.startsWith("@@closed")) { linkDown(l.length() > 9 ? l.c_str() + 9 : "closed"); helloAt = millis() - 3000; return; }
  if (l.startsWith("@@f ")) { if (rxFrame.length() < 40000) rxFrame += l.substring(4); return; }
  if (l == "@@end") { String f = rxFrame; rxFrame = ""; if (mode == SERIAL_BR) onFrame(f.c_str()); return; }
}

// ---- wifi transport ----
/** own: our own CA PEM kept in NVS ("ca"); public: the ISRG roots built in. Never insecure. */
static const char *caPem(bool own) {
  if (own) { caStore = cfg.getString("ca", ""); return caStore.c_str(); }
  return ISRG_ROOTS;
}
static bool parseGw(const String &u) {
  if (!u.startsWith("wss://")) return false;   // never ws:// on Wi-Fi
  String rest = u.substring(6); int slash = rest.indexOf('/');
  String hp = slash < 0 ? rest : rest.substring(0, slash); gwPath = slash < 0 ? "/" : rest.substring(slash);
  int colon = hp.indexOf(':');
  gwHost = colon < 0 ? hp : hp.substring(0, colon); gwPort = colon < 0 ? 443 : hp.substring(colon + 1).toInt();
  return gwHost.length() > 0 && gwPort > 0;
}
/** ws task side: post an event. Never drops connect or disconnect while a data event can go instead. */
static void wsPost(uint8_t type, const uint8_t *p, size_t n) {
  wsq::WsEv e{type, nullptr};
  if (type == 3) { e.data = (char *)malloc(n + 1); if (!e.data) return; memcpy(e.data, p, n); e.data[n] = 0; }
  char *d = rxr.push(e);
  if (d) free(d);
}
static void cursorClear() { if (!curMu) return; xSemaphoreTake(curMu, portMAX_DELAY); free(curSlot); curSlot = nullptr; xSemaphoreGive(curMu); }
static void wsFlushTx() { WsTx t; while (txq && xQueueReceive(txq, &t, 0) == pdTRUE) free(t.data); cursorClear(); }
static void wsEvent(WStype_t type, uint8_t *payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED: wsFails = 0; wsFlushTx(); wsPost(1, nullptr, 0); break;   // nothing queued for an older socket may precede hello
    case WStype_DISCONNECTED: wsFails++; wsc.setReconnectInterval(min<uint32_t>(30000, 1000u << min<uint32_t>(wsFails, 5))); wsFlushTx(); wsPost(2, nullptr, 0); break;
    case WStype_TEXT: wsPost(3, payload, length); break;
    case WStype_ERROR: wsFails++; break;
    default: break;
  }
}
static void wsTaskFn(void *) {
  bool running = false, handlerSet = false;
  String host, path, ca; int port = 443;
  auto startIt = [&]() {
    if (!handlerSet) { wsc.onEvent(wsEvent); wsc.enableHeartbeat(15000, 4000, 2); handlerSet = true; }
    wsFails = 0; wsc.setReconnectInterval(2000);
    wsc.beginSslWithCA(host.c_str(), port, path.c_str(), ca.c_str(), "");
    running = true;
  };
  auto stopIt = [&]() { if (running) { wsc.disconnect(); running = false; } wsFlushTx(); };
  for (;;) {
    Ctl c;
    while (xQueueReceive(ctlq, &c, 0) == pdTRUE) {
      if (c.op == 1) { stopIt(); host = c.host; path = c.path; port = c.port; ca = c.ca ? c.ca : ""; startIt(); }
      else if (c.op == 2) stopIt();
      else if (c.op == 3 && running) { wsc.disconnect(); wsFlushTx(); startIt(); }
      free(c.ca);
    }
    if (running) {
      wsc.loop();
      WsTx t;
      while (xQueueReceive(txq, &t, 0) == pdTRUE) { if (wsc.isConnected()) { String j(t.data); wsc.sendTXT(j); } free(t.data); }
      char *cj = nullptr;   // K1: the latest cursor, if any; dropped when the socket is down
      if (curMu && xSemaphoreTake(curMu, 0) == pdTRUE) { cj = curSlot; curSlot = nullptr; xSemaphoreGive(curMu); }
      if (cj) { if (wsc.isConnected()) { String j(cj); wsc.sendTXT(j); } free(cj); }
    }
    vTaskDelay(pdMS_TO_TICKS(running ? 2 : 20));
  }
}
static void wsEnsureTask() {
  if (wsTask) return;
  rxr.lk.h = xSemaphoreCreateMutex(); curMu = xSemaphoreCreateMutex();
  txq = xQueueCreate(8, sizeof(WsTx)); ctlq = xQueueCreate(4, sizeof(Ctl));
  xTaskCreatePinnedToCore(wsTaskFn, "ws", 16384, nullptr, 1, &wsTask, 0);
}
static bool wsCtl(uint8_t op, const char *host = nullptr, int port = 0, const char *path = nullptr, const char *ca = nullptr) {
  if (!ctlq) return false;
  Ctl c; memset(&c, 0, sizeof(c)); c.op = op; c.port = port;
  if (host) strlcpy(c.host, host, sizeof(c.host));
  if (path) strlcpy(c.path, path, sizeof(c.path));
  if (ca) { c.ca = strdup(ca); if (!c.ca) return false; }
  if (xQueueSend(ctlq, &c, 0) != pdTRUE) { free(c.ca); return false; }
  return true;
}
/** Ask the task to disconnect. If the control queue is full, tick() retries. */
static void wsStop() { if (!wsWant) return; wsWant = false; if (!wsCtl(2)) wsStopPending = true; }
/** Main loop side: take what the ws task posted. Never blocks. */
static void wsPump() {
  wsq::WsEv e;
  while (rxr.pop(e)) {   // while no connection is wanted, what is still in the ring is from an old one and is thrown away
    if (wsWant) {
      if (e.type == 1) { linkUp = true; late = false; helloTries = 0; helloOpen = false; menuOpen = false; note("wss connected"); sendHello(); }
      else if (e.type == 2) { if (linkUp || welcomed) linkDown("wss closed"); linkUp = false; }
      else if (e.type == 3 && e.data && linkUp) onFrame(e.data);
    }
    free(e.data);
  }
}
// Up to 4 networks (wifi_ssid_N / wifi_psk_N): scan, join the strongest known one, fall back to the next.
struct Cand { int slot; int rssi; int ch; uint8_t bssid[6]; };
static std::vector<Cand> cands; static size_t candAt = 0;
enum WState { W_IDLE, W_SCAN, W_JOIN, W_UP };
static WState wst = W_IDLE; static uint32_t wstAt = 0;
static int joinedSlot = 0, gwSlot = 0;
static String keyN(const char *base, int n) { return String(base) + n; }
// BSSIDs that timed out on join (RAM only, cleared at boot), so the next round tries the other radios first.
struct Bad { uint8_t b[6]; uint8_t n; };
static std::vector<Bad> bads;
static int badCount(const uint8_t *b) { for (auto &x : bads) if (!memcmp(x.b, b, 6)) return x.n; return 0; }
static void markBad(const uint8_t *b) { for (auto &x : bads) if (!memcmp(x.b, b, 6)) { if (x.n < 255) x.n++; return; } if (bads.size() < 16) { Bad x; memcpy(x.b, b, 6); x.n = 1; bads.push_back(x); } }
static void wifiBackoffIdle(uint32_t now) { wst = W_IDLE; wifiNext = now + wifiBackoff; wifiBackoff = min<uint32_t>(wifiBackoff * 2, 60000); }
static bool wifiEvSet = false;
/** Wi-Fi events for the serial log: reason codes and auth mode only, never an SSID password. */
static void wifiEv(arduino_event_id_t ev, arduino_event_info_t info) {
  if (ev == ARDUINO_EVENT_WIFI_STA_CONNECTED) Serial.printf("wifi-ev: associated ch=%d auth=%d\n", (int)info.wifi_sta_connected.channel, (int)info.wifi_sta_connected.authmode);
  else if (ev == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) { const uint8_t *b = info.wifi_sta_disconnected.bssid; Serial.printf("wifi-ev: disconnected reason=%d bssid=%02x:%02x:%02x:%02x:%02x:%02x rssi=%d\n", (int)info.wifi_sta_disconnected.reason, b[0], b[1], b[2], b[3], b[4], b[5], (int)info.wifi_sta_disconnected.rssi); }
  else if (ev == ARDUINO_EVENT_WIFI_STA_GOT_IP) Serial.println("wifi-ev: got ip");
  else if (ev == ARDUINO_EVENT_WIFI_STA_AUTHMODE_CHANGE) Serial.println("wifi-ev: authmode change");
}
static void startJoin(uint32_t now) {
  if (!wifiEvSet) { WiFi.onEvent(wifiEv); wifiEvSet = true; }
  int slot = cands[candAt].slot;
  String ss = cfg.getString(keyN("wifi_ssid_", slot).c_str(), ""), pw = cfg.getString(keyN("wifi_psk_", slot).c_str(), "");
  // One attempt per window: the core's auto-reconnect re-issued esp_wifi_connect on every reason-2 event, so each
  // auth exchange was cut short by the next one and the following scans returned 0 networks. We own retries here.
  WiFi.setAutoReconnect(false);
  WiFi.disconnect();
  // Join at reduced TX power: at the default (~19.5 dBm) no EHRC AP answered our auth frames (reason 2 on every BSSID).
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  const Cand &c = cands[candAt];
  // Lock the scanned BSSID and channel (as the bedside terminal does) instead of letting the driver pick any AP with this SSID.
  WiFi.begin(ss.c_str(), pw.c_str(), c.ch, c.bssid, true);
  wst = W_JOIN; wstAt = now;
  Serial.printf("net: joining wi-fi slot %d bssid=%02x:%02x:%02x:%02x:%02x:%02x ch=%d rssi %d psk_len=%u txp=%d\n", slot, c.bssid[0], c.bssid[1], c.bssid[2], c.bssid[3], c.bssid[4], c.bssid[5], c.ch, c.rssi, (unsigned)pw.length(), (int)WiFi.getTxPower());
}
static void wifiDropped(const char *why) {
  if (linkUp || welcomed) linkDown(why);
  wsStop();  // the ws task disconnects
  joinedSlot = 0; gwSlot = 0;
}
static void wifiTick(uint32_t now) {
  switch (wst) {
    case W_IDLE:
      if (now < wifiNext) return;
      WiFi.mode(WIFI_STA); WiFi.disconnect(); WiFi.scanDelete(); WiFi.scanNetworks(true);
      wst = W_SCAN; wstAt = now; return;
    case W_SCAN: {
      int n = WiFi.scanComplete();
      if (n == WIFI_SCAN_RUNNING) { if (now - wstAt > 15000) { WiFi.scanDelete(); wifiBackoffIdle(now); } return; }
      if (n < 0) { wifiBackoffIdle(now); return; }
      cands.clear();
      for (int i = 0; i < n; i++) {
        String ss = WiFi.SSID(i); int r = WiFi.RSSI(i); int ch = WiFi.channel(i); uint8_t *bs = WiFi.BSSID(i);
        for (int slot = 1; slot <= 4; slot++) {
          if (!cfg.isKey(keyN("wifi_ssid_", slot).c_str())) continue;
          if (cfg.getString(keyN("wifi_ssid_", slot).c_str(), "") != ss) continue;
          Serial.printf("scan: slot %d bssid=%02x:%02x:%02x:%02x:%02x:%02x ch=%d rssi=%d auth=%d\n", slot, bs[0], bs[1], bs[2], bs[3], bs[4], bs[5], ch, r, (int)WiFi.encryptionType(i));
          // One candidate per BSSID, not per SSID: at EHRC several radios share the name and the strongest ones refuse us.
          Cand c; c.slot = slot; c.rssi = r; c.ch = ch; memcpy(c.bssid, bs, 6); cands.push_back(c);
        }
      }
      WiFi.scanDelete();
      // Order: BSSIDs that already failed go last; otherwise strongest first. At most 6 attempts per round.
      std::sort(cands.begin(), cands.end(), [](const Cand &a, const Cand &b) { int fa = badCount(a.bssid), fb = badCount(b.bssid); if (fa != fb) return fa < fb; return a.rssi > b.rssi; });
      if (cands.size() > 6) cands.resize(6);
      if (cands.empty()) { if (!cfg.isKey("wifi_ssid_1") && !cfg.isKey("wifi_ssid_2") && !cfg.isKey("wifi_ssid_3") && !cfg.isKey("wifi_ssid_4")) note("no wi-fi network configured"); else note(String("no known network in range (") + n + " seen)"); wifiBackoffIdle(now); return; }
      candAt = 0; startJoin(now); return;
    }
    case W_JOIN:
      if (WiFi.status() == WL_CONNECTED) {
        joinedSlot = cands[candAt].slot; wst = W_UP; wifiBackoff = 2000; ntpStarted = false;
        String js = cfg.getString(keyN("wifi_ssid_", joinedSlot).c_str(), "");
        gwSlot = 0;
        for (int g = 1; g <= 2; g++) if (cfg.isKey(keyN("gw_url_", g).c_str()) && cfg.getString(keyN("gw_net_", g).c_str(), "") == js) { gwSlot = g; break; }
        Serial.printf("net: wi-fi up on slot %d, gateway entry %d, rssi %d\n", joinedSlot, gwSlot, WiFi.RSSI());
        return;
      }
      if (now - wstAt > 10000) {
        Serial.printf("net: wi-fi slot %d did not join via %02x:%02x:%02x:%02x:%02x:%02x\n", cands[candAt].slot, cands[candAt].bssid[0], cands[candAt].bssid[1], cands[candAt].bssid[2], cands[candAt].bssid[3], cands[candAt].bssid[4], cands[candAt].bssid[5]);
        markBad(cands[candAt].bssid);
        candAt++;
        if (candAt < cands.size()) startJoin(now); else { WiFi.disconnect(); wifiBackoffIdle(now); }
      }
      return;
    case W_UP: break;
  }
  if (WiFi.status() != WL_CONNECTED) { wifiDropped("wi-fi lost"); wst = W_IDLE; wifiNext = now + 1000; return; }
  if (!ntpStarted) { configTime(0, 0, "pool.ntp.org", "time.google.com"); ntpStarted = true; ntpAt = now; }
  // The clock comes from the gateway's welcome; TLS here checks no dates (mbedTLS has no time). SNTP above runs in the background and is never waited for.
  if (!wsWant && !wsStopPending) {
    if (!gwSlot) { if (now - ntpAt > 5000) { note("no gateway entry matches this network (gw_net_N)"); ntpAt = now; } return; }
    String u = cfg.getString(keyN("gw_url_", gwSlot).c_str(), "");
    if (!parseGw(u)) { if (now - ntpAt > 5000) { note("gateway address must be wss://host[:port]/path"); ntpAt = now; } return; }
    if (!cfg.isKey("name") || !cfg.isKey("token")) { note("device name or token not set"); ntpAt = now; return; }
    String gm = cfg.getString(keyN("gw_mode_", gwSlot).c_str(), "public");
    wsEnsureTask();
    if (!wsCtl(1, gwHost.c_str(), gwPort, gwPath.c_str(), caPem(gm == "own"))) return;   // queue full: try again next tick
    wsWant = true;
    note(String("connecting to the gateway (") + gm + " CA)");
  }
  wsPump();
}

// ---- driver ----
static void tick() {
  uint32_t now = millis();
  uptimeMs();
  if (cancelsDirty && now - cancelsTriedAt >= CANCELS_AGAIN_MS) saveCancels();
  if (!wsWant) wsPump();
  if (mode == OFF) return;
  if (mode == SERIAL_BR) {
    bool bridgeUp = bridgeAt != 0 && now - bridgeAt < 3500;
    if (!bridgeUp) { if (linkUp || welcomed) linkDown("bridge gone"); linkUp = false; return; }
    linkUp = true;
    if (!welcomed && now - helloAt > 5000) {
      if (!cfg.isKey("name")) { note("device name not set"); helloAt = now; return; }
      sendHello();
    }
  } else if (mode == WIFI_WSS) {
    if (wsStopPending && wsCtl(2)) wsStopPending = false;
    wifiTick(now);
    if (wsWant) switch (wsq::helloAction(linkUp, welcomed, now, helloAt, helloTries)) {
      case wsq::H_RESEND: note("no welcome yet, sending hello again"); sendHello(); break;
      case wsq::H_RECONNECT: note("no welcome after 3 hellos, reconnecting"); linkUp = false; welcomed = false; helloTries = 0; helloAt = now; wsCtl(3); break;
      default: break;
    }
  }
  tickProtocol(now);
}

static void setMode(Mode m, bool persist) {
  if (mode == WIFI_WSS && m != WIFI_WSS) { wsStop(); WiFi.disconnect(); }
  if (mode != m) linkDown("mode change");
  mode = m; out.kind = 0; helloAt = millis() - 5000; wifiNext = 0; ntpStarted = false; wst = W_IDLE; joinedSlot = 0; gwSlot = 0;
  if (persist) cfg.putInt("net", (int)m);
}
static const char *modeName() { return mode == SERIAL_BR ? "serial" : mode == WIFI_WSS ? "wifi" : "off"; }

/** Before nav starts: the cancels, the unknown-time marks, what is held, and the number counter. Needs the file system only. */
static void loadState() {
  loadCancels(); markOldUnknown(); loadBook();
  uint32_t top = 0;   // the counter is never lower than a number that flash still holds
  std::vector<uint32_t> v; Q.seqs(v);
  if (!v.empty()) top = v.back();
  for (auto &c : cancels) top = max(top, c.seq);
  if (top > Q.seq()) Q.p.putUInt("seq", top);
}

static void begin() {
  int m = cfg.getInt("net", 0);
  mode = OFF; setMode(m == 1 ? SERIAL_BR : m == 2 ? WIFI_WSS : OFF, false);
}

/** K1: true when a cursor may be sent: Wi-Fi mode, welcomed link, ws task running. (Serial bridge mode never carries cursors.) */
static bool cursorReady() { return mode == WIFI_WSS && welcomed && linkUp && wsTask && curMu; }
/** K1: replace the latest-cursor slot. Never blocks (a busy mutex returns false; the caller tries again next loop). Not queued, not stored. */
static bool cursorPost(const char *json) {
  if (!curMu || xSemaphoreTake(curMu, 0) != pdTRUE) return false;
  char *d = strdup(json);
  if (d) { free(curSlot); curSlot = d; }
  xSemaphoreGive(curMu);
  return d != nullptr;
}

/** True while the knob holds a welcomed link to the gateway (the status icon is white wifi; otherwise red wifi-off). */
static bool linked() { return welcomed; }
}  // namespace net
