// Screen pictures without the device. The drawing code is knob.ino's own (ui-cut.inc, made by ui-shot.sh); net.h does what it does on the knob.
#include "netstub.h"
#include "../../knob/fixture.h"
#include "../../knob/golden_data.h"
#include <functional>
#include <fstream>
#include <sstream>
#include <lvgl.h>
#include <math.h>

namespace lgfx { struct rgb565_t { uint16_t raw; }; }
static const int SW = 360, SH = 360;
static uint16_t frameBuf[360 * 360];
struct FakeGfx {   // the panel: keeps what flushCb pushes
  int getStartCount() { return 0; }
  void endWrite() {}
  void waitDMA() {}
  void pushImageDMA(int x, int y, int w, int h, lgfx::rgb565_t *px) { for (int r = 0; r < h; r++) memcpy(&frameBuf[(y + r) * SW + x], px + r * w, w * 2); }
};
static FakeGfx panel, *gfx = &panel;
LV_FONT_DECLARE(ui_icons28);  // as at the top of knob.ino
LV_FONT_DECLARE(ui_icons20);
LV_FONT_DECLARE(ui_icons64);
#include "ui-cut.inc"

// ---- PNG (8 bit RGB, stored deflate blocks) ----
static uint32_t crc32of(const std::string &s) { uint32_t c = 0xFFFFFFFFu; for (unsigned char b : s) { c ^= b; for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1))); } return ~c; }
static void be32(std::string &s, uint32_t v) { for (int k = 24; k >= 0; k -= 8) s += (char)(v >> k); }
static void chunk(std::string &png, const char *type, const std::string &data) { be32(png, data.size()); std::string c = type + data; png += c; be32(png, crc32of(c)); }
/** The frame as the round glass shows it: grey outside the circle. */
static void writePng(const std::string &path) {
  std::string raw;
  for (int y = 0; y < SH; y++) {
    raw += (char)0;
    for (int x = 0; x < SW; x++) {
      uint16_t p = frameBuf[y * SW + x];
      int r = (p >> 11) * 255 / 31, g = ((p >> 5) & 63) * 255 / 63, b = (p & 31) * 255 / 31;
      float dx = x + 0.5f - SW / 2.0f, dy = y + 0.5f - SH / 2.0f;
      if (dx * dx + dy * dy > (SW / 2.0f) * (SW / 2.0f)) r = g = b = 128;
      raw += (char)r; raw += (char)g; raw += (char)b;
    }
  }
  uint32_t a = 1, s2 = 0; for (unsigned char c : raw) { a = (a + c) % 65521; s2 = (s2 + a) % 65521; }
  std::string z = "\x78\x01";
  for (size_t at = 0; at < raw.size(); at += 65535) {
    uint16_t n = (uint16_t)std::min<size_t>(65535, raw.size() - at);
    z += (char)(at + n == raw.size()); z += (char)(n & 255); z += (char)(n >> 8); z += (char)(~n & 255); z += (char)((~n >> 8) & 255);
    z.append(raw, at, n);
  }
  be32(z, (s2 << 16) | a);
  std::string png = "\x89PNG\r\n\x1a\n", head; be32(head, SW); be32(head, SH); head += std::string("\x08\x02\x00\x00\x00", 5);
  chunk(png, "IHDR", head); chunk(png, "IDAT", z); chunk(png, "IEND", "");
  FILE *f = fopen(path.c_str(), "wb"); if (!f) { perror(path.c_str()); exit(1); }
  fwrite(png.data(), 1, png.size(), f); fclose(f);
  printf("wrote %s\n", path.c_str());
}

// ---- the knob's state for each picture ----
static std::string quiet;
static std::string outDir;
static uint32_t uiMs = 0;
static uint32_t uiTick() { return uiMs; }
static void shot(const char *name) {
  nav::Screen s = nav::screen(ns);
  uiRender(s);
  lv_label_set_text(uiStatus, "\xEE\xAD\x92"); lv_obj_set_style_text_color(uiStatus, lv_color_hex(0xFFFFFF), 0);  // linked, as loop() sets it
  lv_obj_invalidate(lv_screen_active());
  uiMs += 50; lv_refr_now(NULL);
  writePng(outDir + "/" + name + ".png");
}
static void start(const char *menuJson) {
  flash = FakeFlash(); nvs.clear(); Q = Queue(); Q.begin(); net::book = hold::Book(); net::synced = false; net::offsetMs = 0; hostMillis = 100000;
  loadMenu(menuJson, menus[0]);
  ns = nav::initial(&menus[0], TZ_MIN, 0);
}
static void feed(const nav::Input &in) {
  nav::Mode::Kind was = ns.mode.kind;
  nav::Effect e = nav::step(ns, in, nowMs());
  if (e.kind == nav::Effect::STORE) net::storeEffect(e);
  else if (e.kind == nav::Effect::UNDO) net::undoReq(e.seq);
  else if (e.kind == nav::Effect::SEEN) net::seen(e.seq);
  net::heldOpened(was);
}
static void run(uint32_t ms) { for (uint32_t t = 0; t < ms; t += 20) { uiMs += 20; lv_timer_handler(); } }
/** A redraw of the same screen must not send a scrolling row back to its start. */
static void scrollCheck() {
  std::vector<uint16_t> a(frameBuf, frameBuf + SW * SH);
  run(2500); lv_refr_now(NULL);  // lv_refr_now also steps the animations: b and c are taken the same way
  std::vector<uint16_t> b(frameBuf, frameBuf + SW * SH);
  uiRender(nav::screen(ns)); lv_refr_now(NULL);
  std::vector<uint16_t> c(frameBuf, frameBuf + SW * SH);
  printf("scroll check: moved=%s, unchanged by a redraw=%s\n", a != b ? "yes" : "NO", b == c ? "yes" : "NO");
  if (a == b || b != c) exit(1);
}
static void press(const char *button) { nav::Input i; i.type = nav::Input::BUTTON; i.s = button; feed(i); }
static void in(nav::Input::Type t, int dir = 0) { nav::Input i; i.type = t; i.dir = dir; feed(i); }
static void tap(int index) { nav::Input i; i.type = nav::Input::TAP; i.index = index; feed(i); }

int main(int argc, char **argv) {
  outDir = argc > 1 ? argv[1] : "/tmp/knob-ui";
  Serial.capture = &quiet;
  JsonDocument d; deserializeJson(d, FIXTURE_JSON); d["caseId"] = "c1"; d["demo"] = false;
  std::string real; serializeJson(d, real);

  lv_init(); lv_tick_set_cb(uiTick);
  static uint8_t b1[360 * 40 * 2], b2[360 * 40 * 2];
  lv_display_t *disp = lv_display_create(SW, SH);
  lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
  lv_display_set_flush_cb(disp, flushCb);
  lv_display_set_buffers(disp, b1, b2, sizeof b1, LV_DISPLAY_RENDER_MODE_PARTIAL);
  uiBuild();

  start(real.c_str()); shot("1-home");
  in(nav::Input::PRESS); shot("2-list-drugs");
  start(real.c_str()); for (int k = 0; k < 9 && menus[0].home[ns.mode.i].id != "bloodloss"; k++) in(nav::Input::TURN, 1);
  in(nav::Input::PRESS); shot("3-confirm-blood-loss");
  start(real.c_str());
  net::onFrame("{\"type\":\"welcome\",\"now\":\"2026-12-25T12:00:00Z\"}");
  in(nav::Input::PRESS); in(nav::Input::TURN, 1); in(nav::Input::TURN, 1); in(nav::Input::PRESS); in(nav::Input::PRESS);
  net::onFrame("{\"type\":\"ack\",\"seq\":1,\"ok\":true}"); shot("4-result-saved");
  start(FIXTURE_JSON);
  in(nav::Input::PRESS); in(nav::Input::TURN, 1); in(nav::Input::TURN, 1); in(nav::Input::PRESS); in(nav::Input::PRESS);
  shot("5-result-no-link");

  // ---- knob-late: held entries ----
  auto link = [&](const char *json) { start(json); net::mode = net::SERIAL_BR; net::linkUp = true; net::onFrame("{\"type\":\"welcome\",\"now\":\"2026-12-25T12:00:00Z\"}"); };
  auto store = [&](std::initializer_list<int> path) {  // taps on rows from Home, then Save
    ns.mode = nav::Mode();
    for (int i : path) tap(i);
    press("save");
  };
  auto ack = [&](int seq, const char *err) {
    std::string f = "{\"type\":\"ack\",\"seq\":" + std::to_string(seq) + (err ? ",\"ok\":false,\"error\":\"" + std::string(err) + "\"}" : std::string(",\"ok\":true}"));
    net::onFrame(f.c_str());
  };
  auto caseList = [&]() { ns.mode = nav::Mode(); tap(1); };

  link(real.c_str());
  std::initializer_list<int> fent = {0, 3};
  for (int k = 0; k < 3; k++) { store(fent); ack(ns.seq, nullptr); }
  for (int k = 0; k < 2; k++) { store(fent); ack(ns.seq, k ? "case_closed" : "record_signed"); }
  caseList(); shot("6-case-list-not-sent");
  tap(2); shot("7-last-held-selected");
  in(nav::Input::TURN, 1); in(nav::Input::TURN, 1); shot("7b-last-normal-selected");
  in(nav::Input::TURN, -1); in(nav::Input::TURN, -1);
  tap(0); shot("8-held-normal-line-label");
  press("undo"); shot("8b-held-remove-sure");

  {  // the longest line of the menus (ref/golden.json, the current ones), a long server sentence and a long label
    std::ifstream file("../../ref/golden.json"); std::stringstream all; all << file.rdbuf();
    JsonDocument now; deserializeJson(now, all.str(), DeserializationOption::NestingLimit(32));
    std::string longMenu, longLine; std::vector<int> longPath; int longOption = -1;
    JsonDocument m;
    for (const char *name : {"general", "regional"}) {
      Menu menu; if (!loadMenuVar(now["menus"][name], menu)) continue;
      std::function<void(const std::vector<Node> &, std::vector<int>)> walk = [&](const std::vector<Node> &nodes, std::vector<int> at) {
        for (size_t k = 0; k < nodes.size(); k++) {
          std::vector<int> here = at; here.push_back((int)k + (at.empty() ? 0 : 1));  // index 0 of a list is Back
          const Node &n = nodes[k];
          int option = -1; String line = n.kind == Node::ENTRY ? n.line : String("");
          for (size_t j = 0; j < n.options.size(); j++) { String l = nav::fillTpl(n.line_template, n.options[j]); if (l.length() > line.length()) { line = l; option = (int)j; } }
          if (line.length() > longLine.size()) { longLine = line.c_str(); longPath = here; longOption = option; m.clear(); m.set(now["menus"][name]); }
          walk(n.children, here);
        }
      };
      walk(menu.home, {});
    }
    printf("longest entry line (%u): %s\n", (unsigned)longLine.size(), longLine.c_str());
    m["demo"] = false; m["caseId"] = "c1";
    m["case"]["label"] = "OT 3, laparoscopic anterior resection with diverting loop ileostomy, second on the list";
    serializeJson(m, longMenu);
    link(longMenu.c_str());
    ns.mode = nav::Mode(); for (int i : longPath) tap(i); if (longOption >= 0) ns.mode.option = longOption; press("save");
    ack(ns.seq, "The entry was not accepted because the anaesthesia record for this case was closed and archived by the reviewing consultant before it arrived.");
    caseList(); tap(2); shot("9a-last-held-long-row"); scrollCheck(); shot("9a-last-held-long-row-scrolled");
    tap(0); shot("9-held-longest");
    press("undo"); shot("9b-held-longest-remove-sure");
    ns.done[0].error = "The entry was not accepted because the anaesthesia record for this case was closed and archived by the reviewing consultant before it arrived, and a correction has to be written by hand on the paper chart and signed by the consultant in charge of the list.";
    shot("9c-held-reason-cut");
  }

  link(real.c_str()); store(fent); ack(ns.seq, "case_closed"); shot("10-result-not-sent-case-closed");
  link(real.c_str()); store(fent); ack(ns.seq, "The entry was not accepted because the anaesthesia record for this case was closed and archived by the reviewing consultant before it arrived, and a correction has to be written by hand on the paper chart and signed by the consultant in charge of the list."); shot("10b-result-not-sent-longest");
  ns.done[0].error = ns.done[0].error + " " + ns.done[0].error; shot("10c-result-not-sent-cut");  // twice that: the reason is cut, the lines above it are not
  link(real.c_str());
  for (int k = 0; k < 7; k++) { store(k % 2 ? fent : std::initializer_list<int>{0, 2}); ack(ns.seq, "case_closed"); }
  caseList(); tap(2); for (int k = 0; k < 5; k++) in(nav::Input::TURN, 1); shot("7c-last-seven-held-scrolled");
  start(real.c_str()); store(fent); shot("11-result-no-clock");
  // lists with a title and its icon: the longest section name, and the longest sub-list name
  auto listOf = [&](const Menu &menu, const char *name, const char *shotName) {
    for (size_t k = 0; k < menu.home.size(); k++) {
      const Node &sec = menu.home[k];
      if (sec.label == name) { ns.mode = nav::Mode(); ns.mode.kind = nav::Mode::LIST; ns.mode.path = {sec.id}; ns.mode.i = 1; shot(shotName); return; }
      for (const Node &c : sec.children) if (c.kind == Node::LIST && c.label == name) { ns.mode = nav::Mode(); ns.mode.kind = nav::Mode::LIST; ns.mode.path = {sec.id, c.id}; ns.mode.i = 1; shot(shotName); return; }
    }
    printf("no list %s\n", name);
  };
  start(real.c_str()); listOf(menus[0], "Urine total", "12-list-title-urine-total");
  ns.mode = nav::Mode(); tap(0); shot("13-list-title-drugs");
  {
    JsonDocument g; deserializeJson(g, GOLDEN_JSON, DeserializationOption::NestingLimit(32));
    Menu regional; loadMenuVar(g["menus"]["regional"], regional);
    menus[0] = regional; ns = nav::initial(&menus[0], TZ_MIN, 0);
    listOf(menus[0], "Dexmedetomidine infusion", "14-sublist-title-long");
  }

  // ---- spec version 4: refused cancels, Home telling, the Cancel screen ----
  auto home = [&]() { hostMillis += 2000; ns.mode = nav::Mode(); in(nav::Input::TICK); };   // QUIET_MS after the last hand
  auto undone = [&](int seq, const char *err) { std::string f = "{\"type\":\"undone\",\"seq\":" + std::to_string(seq) + ",\"ok\":false,\"error\":\"" + err + "\"}"; net::onFrame(f.c_str()); };
  auto cancelFirst = [&]() { caseList(); tap(2); tap(0); };  // Case, Last 5 entries, the first row: the Cancel screen
  link(real.c_str()); shot("15-home-linked");
  store(fent); ack(ns.seq, nullptr); cancelFirst(); shot("16-cancel-entry");
  press("cancel"); undone(1, "The record is signed, so nothing was cancelled."); home(); shot("17-notice-not-undone");
  link(real.c_str()); store(fent); home(); ack(1, "case_closed"); home(); shot("18-notice-not-sent");
  link(real.c_str()); store(fent); ack(1, nullptr); store(fent); home(); cancelFirst(); ns.mode = nav::Mode(); caseList(); tap(2); tap(1); press("cancel");
  undone(1, "case_closed"); ack(2, "record_signed"); home(); shot("19-notice-entries-to-check");
  store(fent);  // one that waits
  caseList(); shot("20a-case-list-to-check");
  tap(2); shot("20-last-held-not-undone-waiting");
  in(nav::Input::TURN, 1); shot("20b-last-not-undone-selected");
  in(nav::Input::TURN, 1); shot("20c-last-waiting-selected");
  {  // a refused cancel with a long reason and a long case name
    JsonDocument m; deserializeJson(m, real); m["case"]["label"] = "OT 3, laparoscopic anterior resection with diverting loop ileostomy, second on the list";
    std::string json; serializeJson(m, json);
    link(json.c_str()); store(fent); ack(1, nullptr); cancelFirst(); press("cancel");
    undone(1, "The record was signed by the reviewing consultant before the cancel arrived, so nothing was cancelled and a correction has to be written by hand on the paper chart."); home(); shot("21-notice-not-undone-longest");
  }
  link(real.c_str()); flash.full = true; store(fent); shot("22-result-could-not-keep");

  // ---- version 6: a message stands until a hand, and names another patient's case ----
  auto tickAfter = [&](uint32_t ms) { hostMillis += ms; in(nav::Input::TICK); };
  auto onHome = [&](int seq, const char *err) { ns.mode = nav::Mode(); ack(seq, err); };   // refused while nobody looks at the entry
  {
    JsonDocument m; deserializeJson(m, real);
    m["case"]["label"] = "OT 3, laparoscopic anterior resection with diverting loop ileostomy, second on the list";
    std::string longCase, next; serializeJson(m, longCase);
    m["caseId"] = "c2"; m["case"]["label"] = "OT 3, the next patient"; serializeJson(m, next);
    link(longCase.c_str()); store(fent); net::onFrame(("{\"type\":\"menu\",\"menu\":" + next + "}").c_str());
    onHome(1, "record_signed"); home(); shot("v6-1-notice-other-case-long-name");
    tickAfter(11000); shot("v6-2-notice-other-case-calm");
    link(longCase.c_str()); store(fent); net::onFrame(("{\"type\":\"menu\",\"menu\":" + next + "}").c_str()); ack(1, "record_signed"); shot("v6-6-result-refused-other-case");
  }
  link(real.c_str()); for (int k = 0; k < 3; k++) store(fent);
  for (int k = 1; k <= 3; k++) onHome(k, "record_signed");
  home(); shot("v6-3-three-entries-to-check");
  link(real.c_str()); store(fent); ack(1, "case_closed"); shot("v6-4-result-refused");
  tickAfter(11000); shot("v6-5-result-refused-calm");
  return 0;
}
