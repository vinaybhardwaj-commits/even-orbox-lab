// The drawing code of knob.ino with LVGL 9.1.0 on random screens: nothing may leave the round glass, cover a button or the hint, or lose the parts that must stay.
#include "model.h"
#include <lvgl.h>
#include <math.h>
#include <random>
namespace lgfx { struct rgb565_t { uint16_t raw; }; }
#ifndef PANEL
#define PANEL 360
#endif
static const int SW = PANEL, SH = PANEL;
static uint16_t frameBuf[PANEL * PANEL];
struct FakeGfx { int getStartCount() { return 0; } void endWrite() {} void waitDMA() {} void pushImageDMA(int x, int y, int w, int h, lgfx::rgb565_t *px) { for (int r = 0; r < h; r++) memcpy(&frameBuf[(y + r) * SW + x], px + r * w, w * 2); } };
static FakeGfx panel, *gfx = &panel;
LV_FONT_DECLARE(ui_icons28); LV_FONT_DECLARE(ui_icons20); LV_FONT_DECLARE(ui_icons64);
static long textChars = 0;
#include "ui-cut.inc"
static uint32_t rgb(lv_color_t c) { return ((uint32_t)c.red << 16) | ((uint32_t)c.green << 8) | c.blue; }
static uint32_t uiMs = 0; static uint32_t uiTick() { return uiMs; }
static std::mt19937 rng(1);
static int R(int n) { return (int)(rng() % (uint32_t)n); }
static std::string text(int maxLen, bool plain) {
  std::string s; int want = R(8) ? R(maxLen) : 0; const char *odd[] = {"\xC2\xB5g", "\xE2\x80\x94", "\xE2\x80\x99s", "\xC3\xA9", "\xC2\xB7", "\xE2\x82\xB9", "\xF0\x9F\x98\x80", "\"q\"", "\\", "\n", "\t", "Case: ", "\nCase: x", "Reason: "};
  while ((int)s.size() < want) { if (!s.empty()) s += ' '; if (!plain && !R(12)) { s += odd[R(14)]; continue; } int w = R(25) ? 1 + R(12) : 30 + R(40); for (int k = 0; k < w; k++) s += (char)(R(6) ? 'a' + R(26) : "WMil.,0"[R(7)]); }
  return s;
}
static std::map<std::string, int> count; static std::map<std::string, std::string> example;
static void bad(const std::string &k, const std::string &e) { if (!count[k]++) example[k] = e; }
static bool visible(lv_obj_t *o) { return !lv_obj_has_flag(o, LV_OBJ_FLAG_HIDDEN); }
static lv_area_t box(lv_obj_t *o) { lv_area_t a; lv_obj_get_coords(o, &a); return a; }
static bool cross(const lv_area_t &a, const lv_area_t &b) { return a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2; }
/** The lines of a wrapped, centred label against the round glass. */
static void onGlass(lv_obj_t *l, const lv_font_t *f, const std::string &what) {
  lv_area_t a = box(l); const char *t = lv_label_get_text(l); int w = a.x2 - a.x1 + 1, y = a.y1, lh = lv_font_get_line_height(f); float rad = SW / 2.0f;
  uint32_t at = 0; int out = 0;
  while (t[at]) {
    uint32_t n = _lv_text_get_next_line(&t[at], f, 0, w, NULL, LV_TEXT_FLAG_NONE); if (!n) break;
    int lw = lv_text_get_width(&t[at], n, f, 0); float x = lw / 2.0f;
    for (int yy : {y + 3, y + lh - 3}) { float dy = yy - rad; float over = sqrtf(x * x + dy * dy) - rad; if (over > out) out = (int)ceilf(over); }
    if (lw > w) bad(what + ": a line is wider than its box", std::string(t).substr(0, 80));
    y += lh; at += n;
  }
  if (out > 1) bad(what + ": text leaves the round glass (" + std::string(out > 6 ? "more than 6" : "2 to 6") + " px)", std::string(t).substr(0, 200) + " | over " + std::to_string(out));
}
static std::string sum(const std::string &s) { std::string o; for (char c : s.substr(0, 260)) o += c == '\n' ? '/' : c; return o; }
int main(int argc, char **argv) {
  int runs = argc > 1 ? atoi(argv[1]) : 3000; rng.seed(argc > 2 ? atoi(argv[2]) : 1);
  std::string quiet; Serial.capture = &quiet;
  lv_init(); lv_tick_set_cb(uiTick); static uint8_t b1[PANEL * 40 * 2], b2[PANEL * 40 * 2];
  lv_display_t *disp = lv_display_create(SW, SH); lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565); lv_display_set_flush_cb(disp, flushCb); lv_display_set_buffers(disp, b1, b2, sizeof b1, LV_DISPLAY_RENDER_MODE_PARTIAL);
  uiBuild();
  int seen[9] = {0};
  for (int run = 0; run < runs; run++) {
    std::string label = text(R(2) ? 40 : 160, false);
    for (char &c : label) if (c == '\n' || c == '\t') c = ' ';
    if (!loadMenu(menuJson("c1", label, !R(6), false).c_str(), menus[0])) { bad("menu not read", label); continue; }
    ns = nav::initial(&menus[0], TZ_MIN, 0); ns.noCase = !R(12);
    int n = R(5) ? R(12) : R(61); for (int k = 0; k < n; k++) { nav::Done d; d.seq = n - k; d.caseId = R(3) ? "c1" : "c2"; d.line = text(R(3) ? 40 : 90, true).c_str(); if (!d.line.length()) d.line = "x"; d.clock = R(8) ? "17:30" : "--:--"; d.status = R(2) ? 3 : R(2); d.error = R(5) ? (R(3) ? text(R(2) ? 90 : 500, false).c_str() : "case_closed") : ""; d.label = R(5) ? text(R(2) ? 40 : 160, false).c_str() : ""; if (d.status == 1 && R(2)) { d.hasStands = true; d.stands = nav::reasonOf(R(3) ? text(R(2) ? 90 : 500, false).c_str() : "case_closed"); } ns.done.push_back(d); }
    nav::Mode m; int kind = R(9); m.kind = (nav::Mode::Kind)kind;
    if (kind == nav::Mode::LIST) { m.path = {R(2) ? String("drugs") : String("case")}; m.i = R(4); if (m.path[0] == "case") m.i = R(3); }
    if (kind == nav::Mode::CONFIRM) { m.path = {String("drugs")}; m.id = "a1"; m.option = R(4); }
    if (kind == nav::Mode::OFFSET) { m.pending.line = text(80, true).c_str(); m.i = R(4); m.back = std::make_shared<nav::Mode>(); }
    if (kind == nav::Mode::RESULT) { m.result = R(3); m.entrySeq = n ? 1 + R(n) : 0; m.clock = "17:30"; m.line = m.result == 2 ? (std::string("Not sent: ") + text(R(2) ? 90 : 700, false)).c_str() : text(80, true).c_str(); m.until = 1; }
    if (kind == nav::Mode::LAST) { ns.mode.kind = nav::Mode::LAST; int c = (int)nav::lastRows(ns).size(); m.i = c ? R(c) : 0; }
    if (kind == nav::Mode::CANCEL || kind == nav::Mode::HELD) { m.seq = n ? 1 + R(n) : 5; if (R(2)) m.arm = 1; }
    const nav::Done *told = nullptr;
    if (kind == nav::Mode::NOTICE) { m.text = R(2) ? "Case changed" : "No active case"; std::vector<const nav::Done *> look; for (auto &d : ns.done) if (nav::needsLook(d)) look.push_back(&d); if (look.size() && R(4)) { m.hasBody = true; if (R(5)) { told = look[R((int)look.size())]; nav::noticeOf(*told, m.text, m.body); } else { m.text = String((int)look.size()) + " entries to check"; m.body = "See Case, Last 5 entries"; } } }
    ns.mode = m; seen[kind]++;
    nav::Screen s = nav::screen(ns);
    uiRender(s); uiMs += 40; lv_refr_now(NULL);
    std::string who = std::string(kind == nav::Mode::RESULT && m.result == 2 ? "refused Result" : kind == nav::Mode::HELD ? "held screen" : kind == nav::Mode::CANCEL ? "cancel screen" : kind == nav::Mode::RESULT ? "Result" : kind == nav::Mode::CONFIRM ? "confirm" : kind == nav::Mode::LAST ? "Last" : kind == nav::Mode::HOME ? "Home" : kind == nav::Mode::NOTICE ? (m.hasBody ? "notice with a body" : "notice") : "other");
    if (kind == nav::Mode::HOME) continue;
    std::string all = "\"" + sum(lv_label_get_text(uiValue)) + "\"";
    lv_area_t title = box(uiTitle), hint = box(uiHint);
    if (visible(uiValue)) {
      const lv_font_t *f = lv_obj_get_style_text_font(uiValue, LV_PART_MAIN); lv_area_t v = box(uiValue);
      if (strlen(lv_label_get_text(uiValue))) {
        onGlass(uiValue, f, who);
        for (int k = 0; k < nBtns; k++) if (visible(uiBtn[k]) && cross(v, box(uiBtn[k]))) bad(who + ": the text covers a button", all);
        if (cross(v, hint)) bad(who + ": the text covers the hint", all);
        if (cross(v, title)) bad(who + ": the text covers the title", all);
      }
      if (kind == nav::Mode::HELD && n) { const nav::Done *d = nullptr; for (auto &x : ns.done) if (x.seq == m.seq) d = &x; std::string need = asciiFy(d->clock + " " + d->line).c_str(), got = lv_label_get_text(uiValue); if (got.compare(0, need.size(), need)) bad(who + ": the entry line is not whole", all); if (got.find("Reason: ") == std::string::npos) bad(who + ": no reason", all); }
      if (told) { std::string need = asciiFy(told->clock + " " + told->line).c_str(), got = lv_label_get_text(uiValue); if (got.compare(0, need.size(), need)) bad(who + ": the entry line is not whole", all); if (got.find("Reason: ") == std::string::npos) bad(who + ": no reason", all); if (told->hasStands && told->label.length() && got.find("Case: ") == std::string::npos) bad(who + ": no case", all); if (rgb(lv_obj_get_style_border_color(uiRing, LV_PART_MAIN)) != rgb(lv_color_hex(0xFF1744)) && lv_obj_get_style_border_opa(uiRing, LV_PART_MAIN)) bad(who + ": the ring has another colour", std::to_string(rgb(lv_obj_get_style_border_color(uiRing, LV_PART_MAIN)))); }
      if (s.ring == 3 && s.value.indexOf(nav::KEPT) >= 0 && std::string(lv_label_get_text(uiValue)).find(nav::KEPT) == std::string::npos) bad(who + ": the Kept line is gone", all);
    }
    if (kind == nav::Mode::LAST) { auto rows = nav::lastRows(ns); for (int k = 0; k < nRows && rows.size(); k++) { bool look = nav::needsLook(*rows[rowItem[k]]), sel = rowItem[k] == m.i; uint32_t b = rgb(lv_obj_get_style_bg_color(uiRow[k], LV_PART_MAIN)), f = rgb(lv_obj_get_style_text_color(uiRowL[k], LV_PART_MAIN)); if (sel ? (b == 0x9A5B00) != look : (f == 0xFFB300) != look) bad(who + ": a row has the wrong colour", lv_label_get_text(uiRowL[k])); std::string need = asciiFy(rows[rowItem[k]]->clock + " " + rows[rowItem[k]]->line).c_str(), got = lv_label_get_text(uiRowL[k]); if (got.substr(0, 6) != need.substr(0, 6)) bad(who + ": a row shows another entry", got + " for " + need); } if (textW(lv_label_get_text(uiTitle), fSmall) > lv_obj_get_width(uiTitle)) bad(who + ": the title does not fit on one line", lv_label_get_text(uiTitle)); }
    onGlass(uiHint, fSmall, who + " hint");
    for (int k = 0; k < nBtns; k++) { lv_area_t b = box(uiBtn[k]); if (cross(b, hint)) bad(who + ": a button covers the hint", all); if (textW(lv_label_get_text(uiBtnL[k]), fSmall) > btnR[k].w - 6) bad(who + ": a button label is cut", lv_label_get_text(uiBtnL[k])); }
    for (int k = 0; k < nRows; k++) if (visible(uiRow[k]) && cross(box(uiRow[k]), title) && visible(uiTitle)) { bad(who + ": the first row covers the title", lv_label_get_text(uiTitle)); break; }
  }
  printf("panel %d: %d screens (", PANEL, runs); for (int k = 0; k < 9; k++) printf("%d ", seen[k]); printf(")\n");
  for (auto &c : count) printf("  %5d x %s\n          e.g. %s\n", c.second, c.first.c_str(), example[c.first].substr(0, 330).c_str());
  if (count.empty()) printf("  nothing found\n");
  // what drawing a long reason costs: characters measured for one screen (a character is about 1 to 2 us on the knob)
  for (int len : {60, 120, 250, 500, 1000}) {
    ns = nav::initial(&menus[0], TZ_MIN, 0); ns.noCase = false; nav::Done d; d.seq = 1; d.caseId = "c1"; d.line = "Fentanyl 100 mcg IV bolus"; d.clock = "17:30"; d.status = 3; d.label = "Case c1"; std::string e; while ((int)e.size() < len) e += "the reason "; e.resize(len); d.error = e.c_str(); ns.done.push_back(d);
    nav::Mode m; m.kind = nav::Mode::HELD; m.seq = 1; ns.mode = m; nav::Screen sc = nav::screen(ns); textChars = 0; uiRender(sc); printf("  a reason of %4d characters: %ld characters measured\n", len, textChars);
  }
}
