// Round 2: a message that stands for hours. How often the screen is drawn, and what the cursor of the mirror says meanwhile. Built by standing.sh.
#include "actions.h"
#include <lvgl.h>
#include <math.h>
namespace lgfx { struct rgb565_t { uint16_t raw; }; }
static const int SW = 360, SH = 360; static long flushes = 0, renders = 0;
struct FakeGfx { int getStartCount() { return 0; } void endWrite() {} void waitDMA() {} void pushImageDMA(int, int, int, int, lgfx::rgb565_t *) { flushes++; } };
static FakeGfx panel, *gfx = &panel;
LV_FONT_DECLARE(ui_icons28); LV_FONT_DECLARE(ui_icons20); LV_FONT_DECLARE(ui_icons64);
#include "ui-cut.inc"
static uint32_t lvMs = 0; static uint32_t lvTick() { return lvMs; }
static void loops(int64_t ms) { for (int64_t e = T + ms; T < e;) { iterate(10); curScreen = nav::screen(ns); String k = curScreen.key(); if (k != lastKey) { lastKey = k; uiRender(curScreen); renders++; } lvMs += 10; lv_timer_handler(); } }
static std::string cur() { cursor::Cur c = cursor::fromNav(ns); return c.screen; }
int main() {
  std::string quietly; lv_init(); lv_tick_set_cb(lvTick); static uint8_t b1[360 * 40 * 2], b2[360 * 40 * 2];
  lv_display_t *disp = lv_display_create(SW, SH); lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565); lv_display_set_flush_cb(disp, flushCb); lv_display_set_buffers(disp, b1, b2, sizeof b1, LV_DISPLAY_RENDER_MODE_PARTIAL); uiBuild();
  freshWorld(); bootOnce(); drawn = lookAt(); loops(4000);
  auto measure = [&](const char *what, int64_t ms) { loops(2000); long f = flushes, r = renders, l = (long)leds.size(); loops(ms); printf("  %-62s %lld min: drawn %ld times, %ld areas sent to the panel, ring of LEDs lit %ld times, mirror \"%s\"\n", what, (long long)(ms / 60000), renders - r, flushes - f, (long)leds.size() - l, cur().c_str()); };
  srv.cases["c1"].isSigned = true; doStore(0, 0); loops(3000); measure("a refused Result that nobody leaves", 3600000);
  printf("     words on the glass: \"%s\"\n", nav::screen(ns).title.c_str());
  setActive(""); measure("the same, and the case has ended (no active case)", 600000); setActive("c1"); loops(4000);
  input(nav::Input::PRESS); loops(500); if (ns.mode.kind != nav::Mode::HOME) input(nav::Input::PRESS); for (auto &d : ns.done) d.told = false; loops(4000); printf("     Home: \"%s\"\n", nav::screen(ns).title.c_str()); measure("Home's own message that nobody leaves", 3600000);
  setActive(""); measure("the same, and the case has ended", 600000);
  measure("the same with a link that drops every minute", 0); for (int k = 0; k < 30; k++) { srv.dropNow = true; long f = flushes; loops(60000); if (k == 29) printf("     last minute: %ld areas sent, mirror \"%s\"\n", flushes - f, cur().c_str()); }
  freshWorld(); bootOnce(); loops(4000); measure("plain Home, for comparison", 3600000);
}
