// Host test for the screen code of knob/knob.ino (cut out by cut.sh), drawn with LVGL: held rows amber, the Cancel button, values of up to three lines.
// Build and run: SRC=ui-test.cpp ./ui-shot.sh
#include "netstub.h"
#include <functional>
#include <lvgl.h>
#include <math.h>
#include "check.h"

namespace lgfx { struct rgb565_t { uint16_t raw; }; }
static const int SW = 360, SH = 360;
struct FakeGfx { int getStartCount() { return 0; } void endWrite() {} void waitDMA() {} void pushImageDMA(int, int, int, int, lgfx::rgb565_t *) {} };
static FakeGfx panel, *gfx = &panel;
LV_FONT_DECLARE(ui_icons28);
LV_FONT_DECLARE(ui_icons20);
LV_FONT_DECLARE(ui_icons64);
#include "ui-cut.inc"

static bool has(const std::string &t, const std::string &p) { return t.find(p) != std::string::npos; }
static uint32_t uiMs = 0;
static uint32_t uiTick() { return uiMs; }
static void draw(const nav::Screen &s) { uiRender(s); uiMs += 50; lv_refr_now(NULL); lv_obj_update_layout(lv_screen_active()); }
static uint32_t rgb(lv_color_t c) { return ((uint32_t)c.red << 16) | ((uint32_t)c.green << 8) | c.blue; }
static uint32_t bg(lv_obj_t *o) { return rgb(lv_obj_get_style_bg_color(o, LV_PART_MAIN)); }
static uint32_t fg(lv_obj_t *o) { return rgb(lv_obj_get_style_text_color(o, LV_PART_MAIN)); }
static std::string label() { return lv_label_get_text(uiValue); }
static int valueBottom() { return lv_obj_get_y(uiValue) + lv_obj_get_height(uiValue); }
static int valueLimit() { return nBtns ? btnR[0].y : lv_obj_get_y(uiHint); }
static nav::ScreenButton btn(const char *id, const char *lab) { nav::ScreenButton b; b.id = id; b.label = lab; return b; }
static nav::Screen valueScreen(const String &v, int ring, bool buttons) {
  nav::Screen s; s.title = "Held"; s.hint = "press = back"; s.hasValue = true; s.value = v; s.ring = ring;
  if (buttons) { s.buttons.push_back(btn("undo", "Remove")); s.buttons.push_back(btn("keep", "Keep")); }
  return s;
}

int main() {
  lv_init(); lv_tick_set_cb(uiTick);
  static uint8_t b1[360 * 40 * 2], b2[360 * 40 * 2];
  lv_display_t *disp = lv_display_create(SW, SH);
  lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
  lv_display_set_flush_cb(disp, flushCb);
  lv_display_set_buffers(disp, b1, b2, sizeof b1, LV_DISPLAY_RENDER_MODE_PARTIAL);
  uiBuild();
  {  // held rows are amber
    nav::Screen s; s.title = "Last entries"; s.hint = "turn";
    for (int k = 0; k < 4; k++) { nav::ScreenItem it; it.text = "row " + String(k); it.index = k; it.held = k < 2; it.selected = k == 0 || k == 2; s.items.push_back(it); }
    s.items[2].selected = false;
    draw(s);
    check(bg(uiRow[0]) == rgb(lv_color_hex(0x9A5B00)), "a selected held row is amber");
    check(fg(uiRowL[1]) == rgb(lv_color_hex(0xFFB300)) && bg(uiRow[1]) == rgb(lv_color_hex(0x1C1C1C)), "a held row not selected has amber text");
    check(fg(uiRowL[2]) == rgb(lv_color_hex(0xB0B0B0)), "another row is grey");
    s.items[0].held = false; draw(s);
    check(bg(uiRow[0]) == rgb(lv_color_hex(0x1E6BFF)), "no longer held: the row is drawn again, blue");
  }
  {  // buttons
    nav::Screen s; s.title = "x"; s.buttons.push_back(btn("cancel", "Cancel")); s.buttons.push_back(btn("save", "Save")); draw(s);
    check(bg(uiBtn[0]) == rgb(lv_color_hex(0xB36B00)), "Cancel is amber, not red");
    check(bg(uiBtn[1]) == rgb(lv_color_hex(0x1B8E3E)), "Save is green");
  }
  const String line = "Fentanyl 100 mcg IV bolus";
  const String longWhy = "Why: the entry was not accepted because the anaesthesia record for this case was closed and archived by the reviewing consultant before it arrived, and a correction has to be written by hand on the paper chart and signed by the consultant in charge of the list";
  const String longCase = "Case: OT 3, laparoscopic anterior resection with diverting loop ileostomy, second on the list, after the emergency laparotomy";
  for (int buttons = 0; buttons < 2; buttons++) for (int ring = 0; ring <= 3; ring += 3) {
    std::string what = std::string(buttons ? "with buttons" : "with a hint") + ", ring " + std::to_string(ring) + ": ";
    draw(valueScreen(line + "\nCase: OT 3\nWhy: signed", ring, buttons));
    check(label() == std::string((line + "\nCase: OT 3\nWhy: signed").c_str()), what + "three short lines are drawn as they are");
    draw(valueScreen(line + "\n" + longCase + "\n" + longWhy, ring, buttons));
    std::string t = label();
    check(t.rfind(std::string(line.c_str()) + "\n", 0) == 0, what + "three long lines: the first is whole");
    check(has(t, "\nCase: ") && has(t, "\nWhy: ") && has(t, "..."), what + "the other two are cut and keep their first words");
    check(valueBottom() <= valueLimit(), what + "it stays above what is under it");
    check(lv_obj_get_style_text_font(uiValue, LV_PART_MAIN) == fSmall, what + "in the small font");
    draw(valueScreen(line + "\n" + longWhy, ring, buttons));
    check(label().rfind(std::string(line.c_str()) + "\nWhy: ", 0) == 0 && valueBottom() <= valueLimit(), what + "two lines: the second is cut");
  }
  {  // one line under a refusal
    draw(valueScreen(longWhy + " " + longWhy, 3, false));
    check(has(label(), "...") && valueBottom() <= valueLimit(), "one long line with the red ring is cut to fit");
    draw(valueScreen("250 mL", 0, false));
    check(label() == "250 mL" && lv_obj_get_style_text_font(uiValue, LV_PART_MAIN) == fBig, "an ordinary value is large");
  }
  return done("ui");
}
