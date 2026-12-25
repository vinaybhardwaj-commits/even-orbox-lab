// OR Box Knob firmware, stage fw1 (hardware bring-up). See ../REPORT-fw1.md.
#define LGFX_USE_V1
#include <Arduino.h>
#include <LovyanGFX.hpp>
#include <lvgl.h>
#include <Wire.h>
#include <Adafruit_NeoPixel.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_system.h>
#include <esp_heap_caps.h>
#include "driver/gpio.h"
#include "menu.h"
#include "nav.h"
#include "cursor.h"
#include "queue.h"
#include "golden.h"
#include "panel_st77961_elecrow.h"
#include "fixture.h"

LV_FONT_DECLARE(ui_icons28);  // Tabler icons (nine section glyphs), 28 px, falls back to Montserrat 16 for text
LV_FONT_DECLARE(ui_icons20);  // Tabler wifi / wifi-off, 20 px
LV_FONT_DECLARE(ui_icons64);  // the same glyphs, 64 px

#define FW_VERSION "knob-fw 1.1 2026-12-25"
#define PIN_LED 48
#define PIN_POWER_LIGHT 40  // HIGH = off
#define PIN_BACKLIGHT 46
#define PIN_ENC_A 45
#define PIN_ENC_B 42
#define PIN_SW 41
#define PIN_TP_SDA 6
#define PIN_TP_SCL 7
#define PIN_TP_RST 13
#define LED_MAX 32
#define HOLD_MS 1000
#define DEBOUNCE_MS 20

template <class PANEL, int W, int H, bool INV, bool RGB>
class LGFXT : public lgfx::LGFX_Device {
  PANEL _p;
  lgfx::Bus_SPI _b;
 public:
  LGFXT() {
    { auto c = _b.config(); c.spi_host = SPI2_HOST; c.spi_mode = 0; c.freq_write = 80000000; c.freq_read = 20000000;
      c.spi_3wire = true; c.use_lock = true; c.dma_channel = SPI_DMA_CH_AUTO;
      c.pin_sclk = 10; c.pin_mosi = 11; c.pin_miso = -1; c.pin_dc = 3; _b.config(c); _p.setBus(&_b); }
    { auto c = _p.config(); c.pin_cs = 9; c.pin_rst = 14; c.pin_busy = -1; c.memory_width = W; c.memory_height = H;
      c.panel_width = W; c.panel_height = H; c.offset_x = 0; c.offset_y = 0; c.offset_rotation = 0;
      c.dummy_read_pixel = 8; c.dummy_read_bits = 1; c.readable = false; c.invert = INV; c.rgb_order = RGB;
      c.dlen_16bit = false; c.bus_shared = false; _p.config(c); }
    setPanel(&_p);
  }
};
using G128 = LGFXT<lgfx::Panel_GC9A01, 240, 240, true, false>;    // 1.28" GC9A01, as Elecrow RotaryScreen_1_28
using G146 = LGFXT<lgfx::Panel_ST77961_Elecrow, 360, 360, false, true>;   // 1.46" ST77961, Elecrow init (see panel_st77961_elecrow.h)

static G128 g128;
static G146 g146;
static lgfx::LGFX_Device *gfx = nullptr;
static uint32_t circleUntil = 0, loopMaxGap = 0, loopLast = 0, gapNoteAt = 0;
static int panelKind = 128, SW = 240, SH = 240;
static const char *panelSrc = "default";

static Adafruit_NeoPixel ring(LED_MAX, PIN_LED, NEO_GRB + NEO_KHZ800);
static Preferences cfg;
static Queue Q;
static const int TZ_MIN = 330;  // India time
static Menu menus[2];
static int curMenu = 0;
static nav::State ns;
static QueueHandle_t evq;
static uint32_t ledOffAt = 0;
static volatile bool selfHold = false;

// ---- input counters (proof of the input path) ----
static volatile uint32_t cEdges = 0, cCw = 0, cCcw = 0, cPress = 0, cHold = 0, cTap = 0;
static volatile int32_t detentTotal = 0;

enum EvType : uint8_t { EV_TURN, EV_PRESS, EV_HOLD, EV_TAP, EV_TAPI, EV_SWIPE, EV_BUTTON, EV_TOUCHHOLD };
struct Ev { uint8_t type; int16_t a, b; char s[14]; };

// ---- encoder ISR: quadrature table, 4 valid transitions = 1 detent (as Elecrow 1.28 example) ----
static volatile int8_t encQ = 0;
static volatile int32_t encPending = 0;
static volatile uint8_t encLast = 0;
static portMUX_TYPE encMux = portMUX_INITIALIZER_UNLOCKED;
DRAM_ATTR static const int8_t encTable[16] = {0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0};

void IRAM_ATTR encISR() {
  uint8_t cur = ((uint8_t)digitalRead(PIN_ENC_A) << 1) | (uint8_t)digitalRead(PIN_ENC_B);
  int8_t mv = encTable[(encLast << 2) | cur];
  portENTER_CRITICAL_ISR(&encMux);
  encLast = cur;
  cEdges++;
  if (mv) {
    encQ += mv;
    if (encQ >= 4) { encPending++; encQ -= 4; }
    else if (encQ <= -4) { encPending--; encQ += 4; }
  }
  portEXIT_CRITICAL_ISR(&encMux);
}

static void pushEv(uint8_t t, int a = 0, int b = 0, const char *str = "") {
  Ev e{t, (int16_t)a, (int16_t)b, {0}};
  strncpy(e.s, str, sizeof(e.s) - 1);
  xQueueSend(evq, &e, 0);
}

// input task: drains detents, debounces the press switch, detects hold (>= HOLD_MS)
static void inputTask(void *) {
  bool raw = false, stable = false, holdFired = false;
  uint32_t lastChange = 0, downAt = 0;
  for (;;) {
    int32_t d;
    portENTER_CRITICAL(&encMux); d = encPending; encPending = 0; portEXIT_CRITICAL(&encMux);
    while (d > 0) { d--; cCw++; detentTotal++; pushEv(EV_TURN, +1); }
    while (d < 0) { d++; cCcw++; detentTotal--; pushEv(EV_TURN, -1); }
    uint32_t now = millis();
    bool r = digitalRead(PIN_SW) == LOW;
    if (r != raw) { raw = r; lastChange = now; }
    if (raw != stable && now - lastChange >= DEBOUNCE_MS) {
      stable = raw;
      if (stable) { downAt = now; holdFired = false; }
      else if (!holdFired) { cPress++; pushEv(EV_PRESS); }
    }
    if (stable && !holdFired && now - downAt >= HOLD_MS) { holdFired = true; cHold++; pushEv(EV_HOLD); }
    vTaskDelay(pdMS_TO_TICKS(2));
  }
}

// ---- touch (CST816D @0x15, polled in the main loop). Tap and swipe are derived from the coordinates; the chip's own gesture byte is logged. ----
static uint8_t touchId = 0;
static volatile uint32_t gestSeen[16] = {0};
static volatile uint8_t gestLast = 0;
static bool touchLog = false;
static bool touchRead(uint16_t &x, uint16_t &y, uint8_t &gest) {
  uint8_t b[6];
  Wire.beginTransmission(0x15); Wire.write(0x01);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(0x15, 6) != 6) return false;
  for (int i = 0; i < 6; i++) b[i] = Wire.read();
  gest = b[0];
  x = ((b[2] & 0x0F) << 8) | b[3];
  y = ((b[4] & 0x0F) << 8) | b[5];
  return b[1] > 0;
}
static void touchInit() {
  Wire.setPins(PIN_TP_SDA, PIN_TP_SCL); Wire.begin(); Wire.setClock(400000);
  pinMode(PIN_TP_RST, OUTPUT); digitalWrite(PIN_TP_RST, LOW); delay(10); digitalWrite(PIN_TP_RST, HIGH); delay(300);
  Wire.beginTransmission(0x15); Wire.write(0xA7);
  if (Wire.endTransmission(false) == 0 && Wire.requestFrom(0x15, 1) == 1) touchId = Wire.read();
}
static void touchPoll(uint32_t now) {
  static uint32_t lastPoll = 0, t0 = 0;
  static bool down = false;
  static uint16_t x0, y0, lx, ly;
  static uint8_t gs = 0;
  if (now - lastPoll < 12) return;
  lastPoll = now;
  uint16_t x, y; uint8_t g = 0;
  bool t = touchRead(x, y, g);
  if (g && g < 16) { gestSeen[g]++; gestLast = g; gs = g; if (touchLog) Serial.printf("touch: chip gesture 0x%02X\n", g); }
  if (t && !down) { down = true; t0 = now; x0 = lx = x; y0 = ly = y; gs = 0; if (touchLog) Serial.printf("touch: down %u,%u\n", x, y); }
  else if (t) { lx = x; ly = y; }
  else if (!t && down) {
    down = false;
    int dx = (int)lx - (int)x0, dy = (int)ly - (int)y0;
    int adx = abs(dx), ady = abs(dy);
    int thr = SW / 7;  // swipe threshold: ~34 px on 240, ~51 px on 360
    const char *res = "tap";
    if (adx >= thr && adx >= ady) { res = dx > 0 ? "right" : "left"; pushEv(EV_SWIPE, 0, 0, res); }
    else if (ady >= thr) { res = dy < 0 ? "up" : "down"; pushEv(EV_SWIPE, 0, 0, res); }  // finger moving up = "up" (next page)
    else if (now - t0 < 700) { cTap++; pushEv(EV_TAP, x0, y0); }
    else { res = "touch-hold"; pushEv(EV_TOUCHHOLD); }
    if (touchLog) Serial.printf("touch: up %u,%u d=(%d,%d) %ums chip=0x%02X -> %s\n", lx, ly, dx, dy, (unsigned)(now - t0), gs, res);
  }
}

// ---- LED ring feedback ----
static void ledFlash(int kind) {
  uint32_t c = kind == 1 ? ring.Color(0, 255, 0) : kind == 2 ? ring.Color(255, 120, 0) : ring.Color(255, 0, 0);
  ring.setBrightness(12);
  ring.fill(c); ring.show();
  ledOffAt = millis() + 400; if (!ledOffAt) ledOffAt = 1;
}
static void ledTick() {
  if (ledOffAt && (int32_t)(millis() - ledOffAt) >= 0) { ring.clear(); ring.show(); ledOffAt = 0; }
}

#include "net.h"

// ---- UI (LVGL 9, round layout), drawn from nav::screen() ----
struct Rect { int x, y, w, h; };
static lv_obj_t *uiStatus, *uiRing, *uiHeader, *uiTitle, *uiHint, *uiValue, *uiRow[5], *uiRowL[5], *uiBtn[6], *uiBtnL[6];
static const int MAXSEC = 12;
static lv_obj_t *uiSec[MAXSEC], *uiSecL[MAXSEC], *uiBigIcon, *uiHomeName, *uiHomeSub;  // Home: the icon ring and its centre
static int nSec = 0, homeSel = 0;
static Rect secR[MAXSEC];
static const lv_font_t *fRow, *fSmall, *fBig;
static Rect rowR[5], btnR[6], valR;
static int nRows = 0, nBtns = 0, rowItem[5];
static String btnId[6];
static nav::Screen curScreen;
static String lastKey;

static void flushCb(lv_display_t *d, const lv_area_t *a, uint8_t *px) {
  if (gfx->getStartCount() > 0) gfx->endWrite();
  gfx->pushImageDMA(a->x1, a->y1, a->x2 - a->x1 + 1, a->y2 - a->y1 + 1, (lgfx::rgb565_t *)px);
  gfx->waitDMA();
  lv_display_flush_ready(d);
}

// The built-in Montserrat fonts have no U+2039, U+203A, U+2212, U+2014 or U+00B7: draw ASCII stand-ins (nav strings stay unchanged).
static String asciiFy(const String &s) {
  String o;
  for (size_t i = 0; i < s.length();) {
    uint8_t c = s[i];
    if (c < 0x80) { o += (char)c; i++; continue; }
    int n = (c >> 5) == 6 ? 2 : (c >> 4) == 14 ? 3 : 4;
    if (i + n > s.length()) break;
    uint32_t cp = c & (0xFF >> (n + 1));
    for (int k = 1; k < n; k++) cp = (cp << 6) | (s[i + k] & 0x3F);
    i += n;
    switch (cp) {
      case 0x2039: o += '<'; break;
      case 0x203A: o += '>'; break;
      case 0x2212: o += '-'; break;
      case 0x2014: o += '-'; break;
      case 0xB7: o += '|'; break;
      default: o += '?';
    }
  }
  return o;
}

static int chordW(int yTop, int yBot, int margin) {
  float R = SW / 2.0f;
  float dy = max(fabsf(yTop - R), fabsf(yBot - R));
  if (dy >= R) return 20;
  return max(20, (int)(2 * sqrtf(R * R - dy * dy)) - margin);
}
static bool isStep(const String &id) { return id.startsWith("step:"); }

static void layoutFor(const nav::Screen &s) {
  float W = SW, H = SH;
  if (!s.sections.empty()) {  // Home: the icon ring; no rows and no buttons
    nRows = 0; nBtns = 0; nSec = min((int)s.sections.size(), MAXSEC); homeSel = s.selected;
    float k = SW / 360.0f; int D = (int)(42 * k), R = (int)(134 * k), c = SW / 2;
    for (int i = 0; i < nSec; i++) {
      float a = -1.5707963f + 6.2831853f * i / nSec;
      secR[i] = {c + (int)lroundf(R * cosf(a)) - D / 2, c + (int)lroundf(R * sinf(a)) - D / 2, D, D};
    }
    return;
  }
  nSec = 0;
  nRows = min((int)s.items.size(), 5);
  float rh = (s.buttons.empty() ? 0.105f : 0.085f) * H;
  for (int k = 0; k < nRows; k++) {
    int top = (int)(0.235f * H + k * rh), h = (int)rh - 3;
    int w = chordW(top, top + h, 14);
    rowR[k] = {(int)((SW - w) / 2), top, w, h};
    rowItem[k] = s.items[k].index;
  }
  nBtns = 0;
  int ns_ = 0, nm = 0;
  for (auto &b : s.buttons) { if (isStep(b.id)) ns_++; else nm++; }
  int gap = 4;
  if (ns_) {
    int top = (int)(0.535f * H), h = (int)(0.095f * H), tw = chordW(top, top + h, 10);
    tw = min(tw, (int)(0.84f * W));
    int bw = (tw - gap * (ns_ - 1)) / ns_, x0 = (SW - tw) / 2, k = 0;
    for (auto &b : s.buttons) if (isStep(b.id) && nBtns < 6) { btnR[nBtns] = {x0 + k * (bw + gap), top, bw, h}; btnId[nBtns] = b.id; nBtns++; k++; }
  }
  if (nm) {
    int top = (int)(0.69f * H), h = (int)(0.115f * H), tw = min(chordW(top, top + h, 10), (int)((nm == 1 ? 0.5f : 0.76f) * W));  // two buttons: wide enough for "Remove, sure?"
    int bw = (tw - gap * (nm - 1)) / nm, x0 = (SW - tw) / 2, k = 0;
    for (auto &b : s.buttons) if (!isStep(b.id) && nBtns < 6) { btnR[nBtns] = {x0 + k * (bw + gap), top, bw, h}; btnId[nBtns] = b.id; nBtns++; k++; }
  }
  valR = {(int)(0.14f * W), (int)(0.24f * H), (int)(0.72f * W), (int)(0.26f * H)};
}

static void uiLabel(lv_obj_t *l, const lv_font_t *f, uint32_t col, int w) {
  lv_obj_set_width(l, w);
  lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
  lv_obj_set_style_text_font(l, f, 0);
  lv_obj_set_style_text_color(l, lv_color_hex(col), 0);
}
static lv_obj_t *uiBox(lv_obj_t *s, lv_obj_t **lbl, int r) {
  lv_obj_t *o = lv_obj_create(s);
  lv_obj_set_style_radius(o, r, 0); lv_obj_set_style_border_width(o, 0, 0); lv_obj_set_style_pad_all(o, 0, 0);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE); lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE);
  *lbl = lv_label_create(o);
  lv_label_set_long_mode(*lbl, LV_LABEL_LONG_DOT);
  lv_obj_set_style_text_align(*lbl, LV_TEXT_ALIGN_CENTER, 0);
  return o;
}

/** Tabler icon name -> its code point in ui_icons28/64 (private use area), as a UTF-8 string. */
static String iconUtf8(const String &name) {
  static const struct { const char *n; uint16_t cp; } T[] = {
    {"pill", 0xEC44}, {"clipboard-list", 0xEA6D}, {"droplet", 0xEA97}, {"alert-triangle", 0xEA06}, {"bed", 0xEB5C},
    {"bottle", 0xEF0B}, {"flask", 0xEBD2}, {"ripple", 0xED82}, {"flag", 0xEAA6}};
  uint16_t cp = 0;
  for (auto &t : T) if (name == t.n) cp = t.cp;
  if (!cp) return String("");
  char b[4] = {(char)(0xE0 | (cp >> 12)), (char)(0x80 | ((cp >> 6) & 0x3F)), (char)(0x80 | (cp & 0x3F)), 0};
  return String(b);
}

static void uiBuild() {
  bool big = SW > 300;
  fRow = big ? &lv_font_montserrat_20 : &lv_font_montserrat_16;
  fSmall = big ? &lv_font_montserrat_16 : &lv_font_montserrat_14;
  fBig = &lv_font_montserrat_20;
  lv_obj_t *s = lv_screen_active();
  lv_obj_set_style_bg_color(s, lv_color_black(), 0);
  lv_obj_remove_flag(s, LV_OBJ_FLAG_SCROLLABLE);
  uiRing = lv_obj_create(s);
  lv_obj_set_size(uiRing, SW, SH); lv_obj_set_pos(uiRing, 0, 0);
  lv_obj_set_style_radius(uiRing, LV_RADIUS_CIRCLE, 0); lv_obj_set_style_bg_opa(uiRing, LV_OPA_TRANSP, 0);
  lv_obj_set_style_border_width(uiRing, 6, 0); lv_obj_set_style_border_opa(uiRing, LV_OPA_TRANSP, 0);
  lv_obj_remove_flag(uiRing, LV_OBJ_FLAG_SCROLLABLE); lv_obj_remove_flag(uiRing, LV_OBJ_FLAG_CLICKABLE);
  uiHeader = lv_label_create(s); lv_label_set_long_mode(uiHeader, LV_LABEL_LONG_SCROLL_CIRCULAR); uiLabel(uiHeader, fSmall, 0x9AA0A6, SW * 0.5f);
  lv_obj_align(uiHeader, LV_ALIGN_TOP_MID, 0, SH * 0.092f);
  uiTitle = lv_label_create(s); lv_label_set_long_mode(uiTitle, LV_LABEL_LONG_SCROLL_CIRCULAR); uiLabel(uiTitle, fSmall, 0xE8EAED, SW * 0.5f);
  lv_obj_align(uiTitle, LV_ALIGN_TOP_MID, 0, SH * 0.165f);
  uiStatus = lv_label_create(s); uiLabel(uiStatus, &ui_icons20, 0xFF4444, 40); lv_obj_align(uiStatus, LV_ALIGN_TOP_MID, 0, (int)(SH * 235 / 360.0f) - 10); lv_obj_add_flag(uiStatus, LV_OBJ_FLAG_HIDDEN);  // one Wi-Fi icon, Home only, inside the safe circle under the section name
  uiHint = lv_label_create(s); lv_label_set_long_mode(uiHint, LV_LABEL_LONG_SCROLL_CIRCULAR); uiLabel(uiHint, fSmall, 0x9AA0A6, SW * 0.5f);
  lv_obj_align(uiHint, LV_ALIGN_BOTTOM_MID, 0, -(int)(SH * 0.085f));
  for (int k = 0; k < 5; k++) { uiRow[k] = uiBox(s, &uiRowL[k], 12); lv_obj_set_style_text_font(uiRowL[k], fRow, 0); }
  for (int k = 0; k < 6; k++) { uiBtn[k] = uiBox(s, &uiBtnL[k], 10); lv_obj_set_style_text_font(uiBtnL[k], fSmall, 0); lv_obj_set_style_text_color(uiBtnL[k], lv_color_white(), 0); }
  uiValue = lv_label_create(s); lv_label_set_long_mode(uiValue, LV_LABEL_LONG_WRAP); uiLabel(uiValue, fBig, 0xFFFFFF, SW * 0.72f);
  // Home: nine icons on a ring, the selected one on a filled blue circle; the centre shows a large icon, the section name and, for a total, "so far N mL".
  for (int k = 0; k < MAXSEC; k++) {
    uiSec[k] = uiBox(s, &uiSecL[k], LV_RADIUS_CIRCLE);
    lv_label_set_long_mode(uiSecL[k], LV_LABEL_LONG_CLIP);
    lv_obj_set_style_text_font(uiSecL[k], &ui_icons28, 0);
    lv_obj_add_flag(uiSec[k], LV_OBJ_FLAG_HIDDEN);
  }
  uiBigIcon = lv_label_create(s); lv_obj_set_style_text_font(uiBigIcon, &ui_icons64, 0); lv_obj_set_style_text_color(uiBigIcon, lv_color_white(), 0);
  lv_obj_set_style_text_align(uiBigIcon, LV_TEXT_ALIGN_CENTER, 0); lv_obj_set_width(uiBigIcon, SW * 0.4f); lv_obj_add_flag(uiBigIcon, LV_OBJ_FLAG_HIDDEN);
  uiHomeName = lv_label_create(s); lv_label_set_long_mode(uiHomeName, LV_LABEL_LONG_DOT); uiLabel(uiHomeName, &lv_font_montserrat_26, 0xFFFFFF, SW * 0.6f); lv_obj_add_flag(uiHomeName, LV_OBJ_FLAG_HIDDEN);
  uiHomeSub = lv_label_create(s); lv_label_set_long_mode(uiHomeSub, LV_LABEL_LONG_DOT); uiLabel(uiHomeSub, fSmall, 0x9AA0A6, SW * 0.5f); lv_obj_add_flag(uiHomeSub, LV_OBJ_FLAG_HIDDEN);
}

static uint32_t btnColour(const String &id) {
  if (id == "save") return 0x1B8E3E;
  if (id == "undo") return 0xB36B00;
  if (id == "cancel") return 0xB36B00;   // as Undo: red is kept for the Wi-Fi icon and the refusal ring
  if (id == "switch") return 0x1E6BFF;
  if (isStep(id)) return 0x24407A;
  return 0x3A3A3A;  // keep
}

static void uiRenderHome(const nav::Screen &s) {
  lv_obj_add_flag(uiHeader, LV_OBJ_FLAG_HIDDEN); lv_obj_add_flag(uiTitle, LV_OBJ_FLAG_HIDDEN); lv_obj_add_flag(uiHint, LV_OBJ_FLAG_HIDDEN); lv_obj_add_flag(uiValue, LV_OBJ_FLAG_HIDDEN);
  for (int k = 0; k < 5; k++) lv_obj_add_flag(uiRow[k], LV_OBJ_FLAG_HIDDEN);
  for (int k = 0; k < 6; k++) lv_obj_add_flag(uiBtn[k], LV_OBJ_FLAG_HIDDEN);
  lv_obj_set_style_border_opa(uiRing, LV_OPA_TRANSP, 0);
  lv_obj_remove_flag(uiStatus, LV_OBJ_FLAG_HIDDEN);
  float k = SW / 360.0f; int c = SW / 2;
  const nav::ScreenSection *sel = nullptr;
  for (int i = 0; i < MAXSEC; i++) {
    if (i >= nSec) { lv_obj_add_flag(uiSec[i], LV_OBJ_FLAG_HIDDEN); continue; }
    const nav::ScreenSection &x = s.sections[i];
    lv_obj_remove_flag(uiSec[i], LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_size(uiSec[i], secR[i].w, secR[i].h); lv_obj_set_pos(uiSec[i], secR[i].x, secR[i].y);
    lv_obj_set_style_bg_color(uiSec[i], lv_color_hex(x.selected ? 0x2B5FA8 : 0x1C1C1C), 0);
    lv_obj_set_style_text_color(uiSecL[i], lv_color_hex(x.selected ? 0xFFFFFF : 0x9AA0A6), 0);
    lv_obj_set_width(uiSecL[i], secR[i].w);
    lv_label_set_text(uiSecL[i], iconUtf8(x.icon).c_str());
    lv_obj_center(uiSecL[i]);
    if (x.selected) sel = &x;
  }
  if (sel) {
    lv_obj_remove_flag(uiBigIcon, LV_OBJ_FLAG_HIDDEN); lv_obj_remove_flag(uiHomeName, LV_OBJ_FLAG_HIDDEN);
    lv_label_set_text(uiBigIcon, iconUtf8(sel->icon).c_str());
    lv_obj_align(uiBigIcon, LV_ALIGN_TOP_MID, 0, c - (int)(62 * k));
    lv_label_set_text(uiHomeName, asciiFy(sel->label).c_str());
    lv_obj_align(uiHomeName, LV_ALIGN_TOP_MID, 0, c + (int)(18 * k));
    String sub = s.noCase ? String("No active case") : s.hasValue ? s.value : (s.hint == "entries are refused" ? String("record signed: entries refused") : String(""));
    lv_obj_set_style_text_color(uiHomeSub, lv_color_hex(s.noCase ? 0xFFB300 : 0x9AA0A6), 0);
    if (sub.length()) { lv_obj_remove_flag(uiHomeSub, LV_OBJ_FLAG_HIDDEN); lv_label_set_text(uiHomeSub, asciiFy(sub).c_str()); lv_obj_align(uiHomeSub, LV_ALIGN_TOP_MID, 0, c + (int)(82 * k)); }
    else lv_obj_add_flag(uiHomeSub, LV_OBJ_FLAG_HIDDEN);
  }
  Serial.printf("UI: Home drawn, %d sections, selected %d \"%s\" icon=%s%s%s\n", nSec, s.selected, sel ? sel->label.c_str() : "-", sel ? sel->icon.c_str() : "-", s.hasValue ? " sub=" : "", s.hasValue ? s.value.c_str() : "");
}

static int textW(const String &t, const lv_font_t *f) { lv_point_t z; lv_text_get_size(&z, t.c_str(), f, 0, 0, LV_COORD_MAX, LV_TEXT_FLAG_NONE); return z.x; }
static int textH(const String &t, const lv_font_t *f, int w) { lv_point_t z; lv_text_get_size(&z, t.c_str(), f, 0, 0, w, LV_TEXT_FLAG_NONE); return z.y; }

/** The title of a screen. With a section icon (lists) the icon goes on a line of its own above the name, so the first row covers neither. */
static void uiTitleSet(const String &icon, const String &name) {
  String ic = iconUtf8(icon);
  bool wide = ic.length() || textW(name, fSmall) > (int)(SW * 0.5f);  // "Last entries | n not sent" must stay on one line
  lv_obj_set_style_text_font(uiTitle, ic.length() ? &ui_icons28 : fSmall, 0);
  lv_obj_set_width(uiTitle, (int)(SW * (wide ? 0.66f : 0.5f)));
  lv_obj_set_height(uiTitle, ic.length() ? 2 * lv_font_get_line_height(&ui_icons28) + 5 : LV_SIZE_CONTENT);  // room for the tails of g and y under the second line
  lv_obj_align(uiTitle, LV_ALIGN_TOP_MID, 0, ic.length() ? (int)(SH * 24 / 360.0f) : (int)(SH * 0.165f));
  String t = ic.length() ? ic + "\n" + name : name;
  lv_label_set_text(uiTitle, t.c_str());
}
/** A hint too long for the bottom of the round glass moves up to where the glass is wider. */
static void uiHintSet(const String &t) {
  bool wide = textW(t, fSmall) > (int)(SW * 0.5f);
  lv_obj_set_width(uiHint, (int)(SW * (wide ? 0.64f : 0.5f)));
  lv_obj_align(uiHint, LV_ALIGN_BOTTOM_MID, 0, -(int)(SH * (wide ? 0.12f : 0.085f)));
  lv_label_set_text(uiHint, t.c_str());
}
/** `t` cut from its end, with "...", until `pre` + t + `post` is no higher than `room`, or only `keep` characters are left. */
static String shorten(const String &pre, const String &t, const String &post, int keep, const lv_font_t *f, int w, int room) {
  if (textH(pre + t + post, f, w) <= room) return t;
  int n = (int)t.length();
  while (n > keep) { String c = t.substring(0, --n) + "..."; if (textH(pre + c + post, f, w) <= room) return c; }
  return t.substring(0, keep) + "...";
}
/** A text that may be long, in the large font if it fits between `top` and `top + room`, centred there. */
static void uiValuePlace(const String &t, const lv_font_t *f, int w, int top, int room) {
  lv_obj_set_style_text_font(uiValue, f, 0);
  lv_obj_set_width(uiValue, w);
  lv_label_set_text(uiValue, t.c_str());
  lv_obj_align(uiValue, LV_ALIGN_TOP_MID, 0, top + max(0, (room - textH(t, f, w)) / 2));
}
/** The room for a long value: from under the title down to the buttons, or else the hint, and never below the part of the round glass that is wide enough. */
static int uiValueRoom(int top) {
  if (nBtns) return btnR[0].y - 4 - top;
  lv_obj_update_layout(uiHint);
  return min((int)lv_obj_get_y(uiHint) - 4, (int)(SH * 0.8f)) - top;
}
/** A value of one line under a refusal: cut to fit. */
static void uiRefusedValue(const String &value) {
  int top = (int)(SH * 82 / 360.0f), room = uiValueRoom(top), w = (int)(SW * 0.74f);
  const lv_font_t *f = textH(value, fBig, w) <= room ? fBig : fSmall;
  uiValuePlace(shorten("", value, "", 10, f, w, room), f, w, top, room);
}
/** A value of up to three lines (held screen, refused Result, notices). The small font before any cut; then the last line is cut, then the middle one,
 *  and the words before ": " stay; the first line is never cut. */
static void uiLinesValue(const String &value) {
  int top = (int)(SH * 82 / 360.0f), room = uiValueRoom(top), w = (int)(SW * 0.74f);
  int a = value.indexOf('\n'), b = a;
  for (int k = (int)value.length() - 1; k > a; k--) if (value[k] == '\n') { b = k; break; }
  String first = value.substring(0, a), mid = b > a ? value.substring(a + 1, b) : String(""), last = value.substring(b + 1);
  mid.replace("\n", " ");
  auto join = [](const String &x, const String &y, const String &z) { return x + (y.length() ? String("\n") + y : String("")) + "\n" + z; };
  auto keep = [](const String &t) { int i = t.indexOf(": "); return i < 0 ? 0 : i + 2; };
  const lv_font_t *f = textH(join(first, mid, last), fBig, w) <= room ? fBig : fSmall;
  last = shorten(join(first, mid, String("")), last, "", keep(last), f, w, room);
  if (mid.length()) mid = shorten(first + "\n", mid, String("\n") + last, keep(mid), f, w, room);
  uiValuePlace(join(first, mid, last), f, w, top, room);
}

static void uiRender(const nav::Screen &s) {
  layoutFor(s);
  if (!s.sections.empty()) { uiRenderHome(s); return; }
  for (int k = 0; k < MAXSEC; k++) lv_obj_add_flag(uiSec[k], LV_OBJ_FLAG_HIDDEN);
  lv_obj_add_flag(uiBigIcon, LV_OBJ_FLAG_HIDDEN); lv_obj_add_flag(uiHomeName, LV_OBJ_FLAG_HIDDEN); lv_obj_add_flag(uiHomeSub, LV_OBJ_FLAG_HIDDEN); lv_obj_add_flag(uiStatus, LV_OBJ_FLAG_HIDDEN);
  lv_obj_add_flag(uiHeader, LV_OBJ_FLAG_HIDDEN); lv_obj_remove_flag(uiTitle, LV_OBJ_FLAG_HIDDEN); lv_obj_remove_flag(uiHint, LV_OBJ_FLAG_HIDDEN);
  lv_label_set_text(uiHeader, "");  // the case name is never drawn in a header: only the Case section shows it
  uiTitleSet(s.icon, asciiFy(s.title));  // lists: the section icon and name, small, at the top
  uiHintSet(asciiFy(s.hint));
  uint32_t fbc = s.ring == 1 ? 0x00C853 : s.ring == 2 ? 0xFFB300 : s.ring == 3 ? 0xFF1744 : 0;
  lv_obj_set_style_border_color(uiRing, lv_color_hex(fbc), 0);
  lv_obj_set_style_border_opa(uiRing, s.ring ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
  for (int k = 0; k < 5; k++) {
    if (k >= nRows) { lv_obj_add_flag(uiRow[k], LV_OBJ_FLAG_HIDDEN); continue; }
    bool sel = s.items[k].selected, held = s.items[k].held;
    String text = asciiFy(s.items[k].text);
    // A row that shows the same thing in the same place is not touched: setting its label again would restart the scroll.
    static String shown[5];
    String key = String(rowR[k].x) + "," + String(rowR[k].y) + "," + String(rowR[k].w) + "," + String(rowR[k].h) + (sel ? "s" : "-") + (held ? "h" : "-") + text;
    if (!lv_obj_has_flag(uiRow[k], LV_OBJ_FLAG_HIDDEN) && key == shown[k]) continue;
    shown[k] = key;
    lv_obj_remove_flag(uiRow[k], LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_size(uiRow[k], rowR[k].w, rowR[k].h); lv_obj_set_pos(uiRow[k], rowR[k].x, rowR[k].y);
    lv_obj_set_style_radius(uiRow[k], rowR[k].h / 2, 0);
    // A held row is amber: the text when it is not selected, the row when it is. Red is kept for the Wi-Fi icon and the refusal ring.
    lv_obj_set_style_bg_color(uiRow[k], lv_color_hex(sel ? (held ? 0x9A5B00 : 0x1E6BFF) : 0x1C1C1C), 0);
    lv_obj_set_style_text_color(uiRowL[k], lv_color_hex(sel ? 0xFFFFFF : held ? 0xFFB300 : 0xB0B0B0), 0);
    lv_label_set_long_mode(uiRowL[k], sel && textW(text, fRow) > rowR[k].w - 12 ? LV_LABEL_LONG_SCROLL_CIRCULAR : LV_LABEL_LONG_DOT);  // one line: the selected row scrolls, the others end in dots
    lv_obj_set_size(uiRowL[k], rowR[k].w - 12, lv_font_get_line_height(fRow));
    lv_label_set_text(uiRowL[k], text.c_str());
    lv_obj_center(uiRowL[k]);
  }
  for (int k = 0; k < 6; k++) {
    if (k >= nBtns) { lv_obj_add_flag(uiBtn[k], LV_OBJ_FLAG_HIDDEN); continue; }
    lv_obj_remove_flag(uiBtn[k], LV_OBJ_FLAG_HIDDEN);
    lv_obj_set_size(uiBtn[k], btnR[k].w, btnR[k].h); lv_obj_set_pos(uiBtn[k], btnR[k].x, btnR[k].y);
    lv_obj_set_style_bg_color(uiBtn[k], lv_color_hex(btnColour(btnId[k])), 0);
    String lab; for (auto &b : s.buttons) if (b.id == btnId[k]) lab = b.label;
    lv_obj_set_width(uiBtnL[k], btnR[k].w - 6);
    lv_label_set_text(uiBtnL[k], asciiFy(lab).c_str());
    lv_obj_center(uiBtnL[k]);
  }
  bool showVal = s.hasValue && s.items.empty();
  if (showVal) {
    lv_obj_remove_flag(uiValue, LV_OBJ_FLAG_HIDDEN);
    if (s.value.indexOf('\n') >= 0) uiLinesValue(asciiFy(s.value));
    else if (s.ring == 3) uiRefusedValue(asciiFy(s.value));
    else {
      lv_obj_set_style_text_font(uiValue, fBig, 0);
      lv_obj_set_width(uiValue, (int)(SW * 0.72f));
      lv_label_set_text(uiValue, asciiFy(s.value).c_str());
      lv_obj_align(uiValue, LV_ALIGN_TOP_MID, 0, valR.y + valR.h / 2 - 20);
    }
  } else lv_obj_add_flag(uiValue, LV_OBJ_FLAG_HIDDEN);
  if (s.hasValue && !s.items.empty()) lv_label_set_text(uiTitle, asciiFy(s.title + " " + s.value).c_str());
}

/** Map a touch point to a nav input: a button, a row (tap on its absolute item index) or a bare tap (index -1). */
static nav::Input touchToInput(int x, int y) {
  nav::Input in; in.type = nav::Input::TAP; in.index = -1;
  if (nSec) {  // Home: a tap on an icon opens that section; a tap on the centre opens the selected one
    for (int k = 0; k < nSec; k++) {
      int cx = secR[k].x + secR[k].w / 2, cy = secR[k].y + secR[k].h / 2, r = secR[k].w * 3 / 4;
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) { in.index = k; return in; }
    }
    int c = SW / 2, rc = SW * 22 / 100;
    if ((x - c) * (x - c) + (y - c) * (y - c) <= rc * rc) in.index = homeSel;
    return in;
  }
  for (int k = 0; k < nBtns; k++)
    if (x >= btnR[k].x && x < btnR[k].x + btnR[k].w && y >= btnR[k].y && y < btnR[k].y + btnR[k].h) { in.type = nav::Input::BUTTON; in.s = btnId[k]; return in; }
  for (int k = 0; k < nRows; k++)
    if (y >= rowR[k].y && y < rowR[k].y + rowR[k].h + 3) { in.index = rowItem[k]; return in; }
  return in;
}

// ---- input -> nav, effects -> queue / LED ----

static void feed(const nav::Input &in) {
  nav::Mode::Kind was = ns.mode.kind;
  nav::Effect e = nav::step(ns, in, nowMs());
  if (e.kind == nav::Effect::STORE) net::storeEffect(e);
  else if (e.kind == nav::Effect::UNDO) net::undoReq(e.seq);
  else if (e.kind == nav::Effect::SEEN) net::seen(e.seq);
  net::heldOpened(was);
}

static void handleEv(const Ev &e) {
  nav::Input in;
  switch (e.type) {
    case EV_TURN: in.type = nav::Input::TURN; in.dir = e.a; break;
    case EV_PRESS: in.type = nav::Input::PRESS; break;
    case EV_HOLD: in.type = nav::Input::HOLD; break;
    case EV_TOUCHHOLD: in.type = nav::Input::TOUCH_HOLD; break;
    case EV_SWIPE: in.type = nav::Input::SWIPE; in.s = e.s; break;
    case EV_BUTTON: in.type = nav::Input::BUTTON; in.s = e.s; break;
    case EV_TAPI: in.type = nav::Input::TAP; in.index = e.a; break;
    case EV_TAP: in = touchToInput(e.a, e.b); break;
    default: return;
  }
  feed(in);
}

// ---- serial config + commands (secrets are never echoed) ----
static String caBuf;
static bool caMode = false;

static bool nameOk(const String &s) {
  if (s.length() < 1 || s.length() > 16) return false;
  for (size_t i = 0; i < s.length(); i++) { char c = s[i]; if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false; }
  return true;
}
/** NVS key for a config word, or nullptr. wifi_ssid_N / wifi_psk_N (N 1..4), gw_url_N / gw_mode_N / gw_net_N (N 1..2), device, token, ca. */
static String cfgKeyBuf;
static const char *cfgKey(const String &k) {
  if (k == "device") return "name";
  if (k == "token") return "token";
  if (k == "ca") return "ca";
  if (k == "case") return "lastcase";
  int n = k.length() ? k.charAt(k.length() - 1) - '0' : -1;
  String base = k.length() > 2 ? k.substring(0, k.length() - 1) : String("");
  if ((base == "wifi_ssid_" || base == "wifi_psk_") && n >= 1 && n <= 4) { cfgKeyBuf = k; return cfgKeyBuf.c_str(); }
  if ((base == "gw_url_" || base == "gw_mode_" || base == "gw_net_") && n >= 1 && n <= 2) { cfgKeyBuf = k; return cfgKeyBuf.c_str(); }
  return nullptr;
}
static void wifiStatus() {
  wl_status_t s = WiFi.status();
  if (s == WL_CONNECTED) Serial.printf("wifi: connected ip=%s rssi=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  else Serial.printf("wifi: not connected (status=%d)\n", (int)s);
}
static void wifiConnect(bool) { wifiStatus(); }  // the network layer (net.h) owns joining
static void printCfg() {
  const char *fixed[] = {"name", "token", "ca"};
  for (auto k : fixed) Serial.printf("cfg %s: %s\n", k, cfg.isKey(k) ? "set" : "unset");
  for (int n = 1; n <= 4; n++) Serial.printf("cfg wifi_%d: ssid %s, psk %s\n", n, cfg.isKey(net::keyN("wifi_ssid_", n).c_str()) ? "set" : "unset", cfg.isKey(net::keyN("wifi_psk_", n).c_str()) ? "set" : "unset");
  for (int n = 1; n <= 2; n++) Serial.printf("cfg gw_%d: url %s, mode %s, net %s\n", n, cfg.isKey(net::keyN("gw_url_", n).c_str()) ? "set" : "unset", cfg.getString(net::keyN("gw_mode_", n).c_str(), "-").c_str(), cfg.isKey(net::keyN("gw_net_", n).c_str()) ? "set" : "unset");
  Serial.printf("cfg panel: %d (%s)\n", panelKind, panelSrc);
}
static void odLow(int p) { gpio_set_level((gpio_num_t)p, 0); }
static void odRel(int p) { gpio_set_level((gpio_num_t)p, 1); }
static void odInit(int p) { gpio_set_level((gpio_num_t)p, 1); gpio_set_direction((gpio_num_t)p, GPIO_MODE_INPUT_OUTPUT_OD); }
static void odDone() { pinMode(PIN_ENC_A, INPUT); pinMode(PIN_ENC_B, INPUT); pinMode(PIN_SW, INPUT_PULLUP); }
static void encSteps(bool cw, int detents) {
  // idle state 11. CW = 11->01->00->10->11 (+4 transitions). CCW = reverse.
  static const uint8_t cwSeq[4] = {0b01, 0b00, 0b10, 0b11};
  static const uint8_t ccwSeq[4] = {0b10, 0b00, 0b01, 0b11};
  for (int d = 0; d < detents; d++)
    for (int i = 0; i < 4; i++) {
      uint8_t st = cw ? cwSeq[i] : ccwSeq[i];
      gpio_set_level((gpio_num_t)PIN_ENC_A, (st >> 1) & 1);
      gpio_set_level((gpio_num_t)PIN_ENC_B, st & 1);
      delay(4);
    }
}
static void selftestEnc() {
  selfHold = true;
  uint32_t cw0, ccw0, p0, h0; int32_t t0;
  odInit(PIN_ENC_A); odInit(PIN_ENC_B); odInit(PIN_SW);
  delay(50);
  auto snap = [&]() { cw0 = cCw; ccw0 = cCcw; p0 = cPress; h0 = cHold; t0 = detentTotal; };
  auto rep = [&](const char *name, bool pass, const char *extra) { Serial.printf("  %-34s %s %s\n", name, pass ? "PASS" : "FAIL", extra); };
  char b[64];
  snap(); encSteps(true, 1); delay(60);
  snprintf(b, sizeof b, "(detents %+ld)", (long)(detentTotal - t0)); rep("encoder 1 step clockwise", detentTotal - t0 == 1 && cCw - cw0 == 1, b);
  snap(); encSteps(false, 1); delay(60);
  snprintf(b, sizeof b, "(detents %+ld)", (long)(detentTotal - t0)); rep("encoder 1 step counter-clockwise", detentTotal - t0 == -1 && cCcw - ccw0 == 1, b);
  snap(); encSteps(true, 3); delay(60);
  snprintf(b, sizeof b, "(detents %+ld)", (long)(detentTotal - t0)); rep("encoder 3 steps clockwise", detentTotal - t0 == 3, b);
  snap(); encSteps(false, 3); delay(60);
  snprintf(b, sizeof b, "(detents %+ld)", (long)(detentTotal - t0)); rep("encoder 3 steps counter-clockwise", detentTotal - t0 == -3, b);
  snap(); odLow(PIN_SW); delay(5); odRel(PIN_SW); delay(150);
  snprintf(b, sizeof b, "(presses %+ld)", (long)(cPress - p0)); rep("debounce: 5 ms glitch ignored", cPress == p0 && cHold == h0, b);
  snap(); odLow(PIN_SW); delay(150); odRel(PIN_SW); delay(150);
  snprintf(b, sizeof b, "(presses %+ld holds %+ld)", (long)(cPress - p0), (long)(cHold - h0)); rep("press 150 ms = press", cPress - p0 == 1 && cHold == h0, b);
  snap(); odLow(PIN_SW); delay(1150); odRel(PIN_SW); delay(150);
  snprintf(b, sizeof b, "(presses %+ld holds %+ld)", (long)(cPress - p0), (long)(cHold - h0)); rep("hold 1150 ms = hold only", cPress == p0 && cHold - h0 == 1, b);
  snap(); odLow(PIN_SW); delay(900); odRel(PIN_SW); delay(150);
  snprintf(b, sizeof b, "(presses %+ld holds %+ld)", (long)(cPress - p0), (long)(cHold - h0)); rep("900 ms = press, not hold", cPress - p0 == 1 && cHold == h0, b);
  odDone();
  delay(100);
  xQueueReset(evq);
  selfHold = false;
}
static void selftest() {
  uint16_t x, y;
  Serial.printf("SELFTEST %s\n", FW_VERSION);
  Serial.printf("  panel: kind=%d (%s) %dx%d\n", panelKind, panelSrc, SW, SH);
  Serial.printf("  touch: chipID=0x%02X (CST816D=0xB6) tapsSeen=%u\n", touchId, (unsigned)cTap);
  Serial.printf("  encoder: detentTotal=%+ld cw=%u ccw=%u edges=%u presses=%u holds=%u\n", (long)detentTotal, (unsigned)cCw,
                (unsigned)cCcw, (unsigned)cEdges, (unsigned)cPress, (unsigned)cHold);
  Serial.printf("  pins: A=%d B=%d SW=%d\n", digitalRead(PIN_ENC_A), digitalRead(PIN_ENC_B), digitalRead(PIN_SW));
  Serial.printf("  queue: len=%d seq=%u boot=%u\n", Q.length(), (unsigned)Q.seq(), (unsigned)Q.bootId);
  Serial.printf("  heap: free=%u min=%u largest=%u | psram free=%u of %u\n", (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMinFreeHeap(),
                (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL), (unsigned)ESP.getFreePsram(), (unsigned)ESP.getPsramSize());
  Serial.printf("  lfs: total=%u used=%u\n", (unsigned)LittleFS.totalBytes(), (unsigned)LittleFS.usedBytes());
  Serial.printf("  power light pin40=%d (HIGH=off)\n", digitalRead(PIN_POWER_LIGHT));
  nav::Screen sc = nav::screen(ns);
  Serial.printf("  nav: mode=%d title=\"%s\" seq=%d done=%u menu=\"%s\" (%u home nodes)\n", (int)ns.mode.kind, sc.title.c_str(), ns.seq, (unsigned)ns.done.size(), ns.menu->caseLabel.c_str(), (unsigned)ns.menu->home.size());
  Serial.printf("  chip gestures seen:");
  bool any = false; for (int g = 1; g < 16; g++) if (gestSeen[g]) { Serial.printf(" 0x%02X x%u", g, (unsigned)gestSeen[g]); any = true; }
  Serial.println(any ? "" : " none yet (nothing swiped since boot)");
  (void)x; (void)y;
}
static void printView() {
  nav::Screen sc = nav::screen(ns);
  Serial.printf("SCREEN header=\"%s\" title=\"%s\" ring=%d\n", sc.header.c_str(), sc.title.c_str(), sc.ring);
  for (auto &x : sc.sections) Serial.printf("  %c section %d %s (%s)%s\n", x.selected ? '>' : ' ', x.index, x.label.c_str(), x.icon.c_str(), x.hasTotal ? (String(" total ") + nav::fmtNum(x.total)).c_str() : "");
  if (!sc.icon.isEmpty()) Serial.printf("  icon: %s\n", sc.icon.c_str());
  for (auto &i : sc.items) Serial.printf("  %c [%d] %s\n", i.selected ? '>' : ' ', i.index, i.text.c_str());
  if (sc.hasValue) Serial.printf("  value: %s\n", sc.value.c_str());
  for (auto &b : sc.buttons) Serial.printf("  button %s: %s\n", b.id.c_str(), b.label.c_str());
  Serial.printf("  hint: %s\n", sc.hint.c_str());
}

// ---- menu loading over serial (chunked): menu load <bytes> / menu c <text> ... / menu end ----
static String menuBuf; static int menuExpect = 0; static bool menuRx = false;
static bool menuInstall(const char *json, bool persist) {
  int nxt = 1 - curMenu;
  if (!loadMenu(json, menus[nxt])) return false;
  // A dev load is a fresh start on that menu.
  ns = nav::initial(&menus[nxt], TZ_MIN, (int)Q.seq(), net::restoreDone(TZ_MIN));
  curMenu = nxt;
  if (persist) { File f = LittleFS.open("/menu.json", "w"); if (f) { f.print(json); f.close(); } }
  return true;
}
static void menuCmd(const String &rest) {
  if (rest.startsWith("load")) { menuExpect = rest.substring(4).toInt(); menuBuf = ""; menuBuf.reserve(menuExpect + 16); menuRx = true; Serial.printf("menu: send %d bytes in 'menu c <text>' chunks, then 'menu end'\n", menuExpect); }
  else if (rest.startsWith("c ")) { if (!menuRx) { Serial.println("menu: no load in progress"); return; } menuBuf += rest.substring(2); Serial.printf("menu: ok %u\n", (unsigned)menuBuf.length()); }
  else if (rest == "end") {
    menuRx = false;
    if ((int)menuBuf.length() != menuExpect) { Serial.printf("menu: size mismatch (%u of %d), not installed\n", (unsigned)menuBuf.length(), menuExpect); return; }
    bool ok = menuInstall(menuBuf.c_str(), true);
    Serial.printf("menu: %s (%u bytes) case=\"%s\" nodes=%u\n", ok ? "installed" : "PARSE FAILED, kept the old menu", (unsigned)menuBuf.length(), ns.menu->caseLabel.c_str(), (unsigned)ns.menu->home.size());
    menuBuf = "";
  } else if (rest == "clear") { LittleFS.remove("/menu.json"); Serial.println("menu: stored menu removed, restarting"); delay(150); ESP.restart(); }
  else Serial.printf("menu: case=\"%s\" id=%s nodes=%u (%s)\n", ns.menu->caseLabel.c_str(), ns.menu->caseId.c_str(), (unsigned)ns.menu->home.size(), LittleFS.exists("/menu.json") ? "from /menu.json" : "baked fixture.json");
}

static void runCmd(String line) {
  line.trim();
  if (!line.length()) return;
  int sp = line.indexOf(' ');
  String c = sp < 0 ? line : line.substring(0, sp);
  String rest = sp < 0 ? "" : line.substring(sp + 1);
  if (c == "help") {
    Serial.println("cmds: help | golden | fuzz [n] | selftest [enc] | cfg | status | set <wifi_ssid_N|wifi_psk_N|gw_url_N|gw_mode_N|gw_net_N|device|token> <v> | set ca (lines, end '.') | unset <key> | panel <128|146|auto>");
    Serial.println("      view | sim turn <+1|-1> | sim press | sim hold | sim tap <index> | sim button <id> | gesture <up|down|left|right|tap|hold> | gestures | touchlog <on|off>");
    Serial.println("      menu load <bytes> / menu c <text> / menu end | menu | menu clear | q len|list|add|ack <seq>|clear | led <green|amber|red> | wifi | reset");
  } else if (c == "golden") { golden::run(true, 500); }
  else if (c == "fuzz") {
    JsonDocument doc; Menu gen, reg; nav::Effect dummy; (void)dummy;
    if (!golden::loadFixtures(doc, gen, reg)) { Serial.println("fixtures failed"); return; }
    golden::Counts k; golden::fuzz(gen, reg, rest.length() ? rest.toInt() : 500, k);
  } else if (c == "selftest") {
    if (rest == "enc") { Serial.println("SELFTEST enc (pin-driven, open-drain on A/B/SW; mechanical knob not exercised)"); selftestEnc(); }
    else selftest();
  } else if (c == "cfg") printCfg();
  else if (c == "status") { printCfg(); wifiStatus(); }
  else if (c == "set") {
    int s2 = rest.indexOf(' ');
    String k = s2 < 0 ? rest : rest.substring(0, s2);
    String v = s2 < 0 ? "" : rest.substring(s2 + 1);
    const char *key = cfgKey(k);
    if (!key) { Serial.println("set: unknown key"); return; }
    if (k == "ca") { caMode = true; caBuf = ""; Serial.println("ca: send PEM lines, finish with a line containing only '.'"); return; }
    if (!v.length()) { Serial.println("set: empty value"); return; }
    if (k == "device" && !nameOk(v)) { Serial.println("set device: 1-16 chars of [a-z0-9-]"); return; }
    if (k.startsWith("gw_url_") && !v.startsWith("wss://")) { Serial.println("set gw_url: must start with wss://"); return; }
    if (k.startsWith("gw_mode_") && v != "own" && v != "public") { Serial.println("set gw_mode: own or public"); return; }
    if (k.startsWith("wifi_ssid_") && v.length() > 32) { Serial.println("set wifi_ssid: at most 32 characters"); return; }
    if (k.startsWith("wifi_psk_") && (v.length() < 8 || v.length() > 63)) { Serial.println("set wifi_psk: 8 to 63 characters"); return; }
    cfg.putString(key, v);
    Serial.printf("%s set\n", k.c_str());
  } else if (c == "unset") {
    const char *key = cfgKey(rest);
    if (!key) { Serial.println("unset: unknown key"); return; }
    cfg.remove(key); Serial.printf("%s unset\n", key);
  } else if (c == "panel") {
    if (rest == "128" || rest == "146") { cfg.putInt("panel", rest.toInt()); Serial.println("panel set, restarting"); delay(150); ESP.restart(); }
    else if (rest == "auto") { cfg.remove("panel"); Serial.println("panel auto (default 146), restarting"); delay(150); ESP.restart(); }
    else Serial.println("panel: 128|146|auto");
  } else if (c == "wifi") wifiConnect(true);
  else if (c == "net") {
    if (rest == "menu") { net::needMenu = true; Serial.println("net: menu refresh requested"); }
    else if (rest == "serial" || rest == "wifi" || rest == "off") { net::setMode(rest == "serial" ? net::SERIAL_BR : rest == "wifi" ? net::WIFI_WSS : net::OFF, true); Serial.printf("net mode %s (saved)\n", net::modeName()); }
    else {
      net::countUnknown();
      Serial.printf("net: mode=%s link=%d welcomed=%d clock=%s queue=%d unknown=%d undo_ops=%u acked=%u refused=%u retried=%u menus=%u dropped=%u\n", net::modeName(), net::linkUp, net::welcomed, net::synced ? "synced" : "unsynced", Q.length(), net::unknownCount, (unsigned)net::cancels.size(), (unsigned)net::cAcked, (unsigned)net::cRefused, (unsigned)net::cRetried, (unsigned)net::cMenus, (unsigned)net::cMenusDropped);
      Serial.printf("net: case=%s nocase=%d device=%s gw=%s last=\"%s\"\n", ns.menu->caseId.c_str(), (int)ns.noCase, cfg.isKey("name") ? "set" : "unset", cfg.isKey("gw_url_1") ? "set" : "unset", net::lastNote.c_str());
      Serial.printf("loop: max gap %u ms since the last status\n", (unsigned)loopMaxGap); loopMaxGap = 0;
      if (net::synced) Serial.printf("net: time now %s\n", net::isoOf(nowMs()).c_str());
    }
  } else if (c == "netlog") { File f = LittleFS.open("/log.txt", "r"); if (f) { Serial.print(f.readString()); f.close(); } else Serial.println("(no log)"); }
  else if (c == "sim") {
    if (rest.startsWith("turn")) pushEv(EV_TURN, rest.indexOf('-') >= 0 ? -1 : 1);
    else if (rest == "press") pushEv(EV_PRESS);
    else if (rest == "hold") pushEv(EV_HOLD);
    else if (rest.startsWith("tap")) pushEv(EV_TAPI, rest.substring(3).toInt());
    else if (rest.startsWith("button")) { String id = rest.substring(6); id.trim(); pushEv(EV_BUTTON, 0, 0, id.c_str()); }
    else { Serial.println("sim: turn <+1|-1> | press | hold | tap <index> | button <id>"); return; }
    delay(80);
    printView();
  } else if (c == "gesture") {
    if (rest == "up" || rest == "down" || rest == "left" || rest == "right") pushEv(EV_SWIPE, 0, 0, rest.c_str());
    else if (rest == "hold") pushEv(EV_TOUCHHOLD);
    else if (rest == "tap") { nav::Screen sc = nav::screen(ns); layoutFor(sc); pushEv(EV_TAPI, sc.items.empty() ? -1 : sc.selected); }
    else { Serial.println("gesture: up|down|left|right|tap"); return; }
    delay(80);
    printView();
  } else if (c == "gestures") {
    Serial.printf("chip gestures seen:");
    bool any = false; for (int g = 1; g < 16; g++) if (gestSeen[g]) { Serial.printf(" 0x%02X x%u", g, (unsigned)gestSeen[g]); any = true; }
    Serial.println(any ? "" : " none (nothing swiped since boot)");
    Serial.println("CST816D codes: 0x01 slide, 0x02 slide, 0x03 left, 0x04 right, 0x05 single tap, 0x0B double tap, 0x0C long press (up/down order per Elecrow header; direction here is taken from coordinates)");
  } else if (c == "touchlog") { touchLog = rest == "on"; Serial.printf("touchlog %s\n", touchLog ? "on" : "off"); }
  else if (c == "view") printView();
  else if (c == "menu") menuCmd(rest);
  else if (c == "circle") {  // panel check: 1 px circle r=SW/2-2 and crosshair at the centre, drawn straight on the panel for 12 s, then the UI is redrawn
    int m = SW / 2; gfx->drawCircle(m, m, m - 2, 0xFFFF); gfx->drawFastHLine(0, m, SW, 0xF800); gfx->drawFastVLine(m, 0, SH, 0xF800); gfx->drawRect(0, 0, SW, SH, 0x07E0);
    circleUntil = millis() + 12000; Serial.printf("circle: r=%d centre=(%d,%d) panel offset 0,0 memory %dx%d\n", m - 2, m, m, SW, SH);
  }
  else if (c == "q") {
    if (rest == "len") Serial.printf("queue len=%d seq=%u\n", Q.length(), (unsigned)Q.seq());
    else if (rest == "list") { Serial.printf("queue len=%d seq=%u\n", Q.length(), (unsigned)Q.seq()); Q.list(Serial); }
    else if (rest.startsWith("addraw ")) {  // test: q addraw <caseId> <json body>
      String r = rest.substring(7); int sp2 = r.indexOf(' ');
      if (sp2 < 0) { Serial.println("q addraw <caseId> <json>"); return; }
      String cid = r.substring(0, sp2), body = r.substring(sp2 + 1);
      uint32_t s = Q.bump();
      bool ok = Q.push(s, cid, body, "Test entry", 0, millis(), net::synced ? (long long)nowMs() : 0LL);
      net::kick(); if ((int)s > ns.seq) ns.seq = s;
      Serial.printf("q addraw seq=%u ok=%d\n", (unsigned)s, ok);
    }
    else if (rest == "add" || rest.startsWith("addcase ")) {
      uint32_t s = Q.bump();
      String cid = rest.startsWith("addcase ") ? rest.substring(8) : ns.menu->caseId; cid.trim();
      bool ok = Q.push(s, cid, rest.startsWith("addcase ") ? "{\"entry\":{\"group\":\"event\",\"entry\":\"induction\"}}" : "{\"entry\":{\"group\":\"test\"}}", "Test entry", 0, millis(), net::synced ? (long long)nowMs() : 0LL);
      net::kick();
      Serial.printf("q add seq=%u ok=%d\n", (unsigned)s, ok);
      if ((int)s > ns.seq) ns.seq = s;
    } else if (rest.startsWith("readd ")) {  // test: replay an already-sent seq (the server must store nothing)
      String r = rest.substring(6); int sp2 = r.indexOf(' ');
      if (sp2 < 0) { Serial.println("q readd <seq> <caseId>"); return; }
      uint32_t s = r.substring(0, sp2).toInt(); String cid = r.substring(sp2 + 1); cid.trim();
      bool ok = Q.push(s, cid, "{\"entry\":{\"group\":\"event\",\"entry\":\"induction\"}}", "Test entry", 0, millis(), net::synced ? (long long)nowMs() : 0LL);
      net::kick();
      Serial.printf("q readd seq=%u ok=%d\n", (unsigned)s, ok);
    } else if (rest.startsWith("undo ")) { uint32_t s = rest.substring(5).toInt(); net::undoReq(s); net::kick(); Serial.printf("q undo seq=%u requested\n", (unsigned)s); }
    else if (rest.startsWith("ack")) { uint32_t s = rest.substring(3).toInt(); Serial.printf("q ack seq=%u removed=%d\n", (unsigned)s, Q.remove(s)); }
    else if (rest == "clear") Serial.printf("q cleared %d\n", Q.clear());
    else Serial.println("q: len|list|add|ack <seq>|clear");
  } else if (c == "led") {
    ledFlash(rest == "green" ? 1 : rest == "amber" ? 2 : rest == "red" ? 3 : 2);
    Serial.printf("led %s 400ms\n", rest.c_str());
  } else if (c == "reset") { Serial.println("restarting"); delay(150); ESP.restart(); }
  else Serial.println("unknown command (help)");
}

static String serBuf;
static void serialPoll() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch != '\n') { if (serBuf.length() < 4200) serBuf += ch; continue; }
    String l = serBuf; serBuf = "";
    if (l.startsWith("@@")) { net::serialLine(l); continue; }
    if (caMode) {
      if (l == ".") { caMode = false; cfg.putString("ca", caBuf); Serial.printf("ca set (%u bytes)\n", (unsigned)caBuf.length()); }
      else caBuf += l + "\n";
    } else runCmd(l);
  }
}

void setup() {
  // lights first: keep the power light off, ring off, backlight off until the UI is ready
  pinMode(PIN_POWER_LIGHT, OUTPUT); digitalWrite(PIN_POWER_LIGHT, HIGH);
  pinMode(PIN_BACKLIGHT, OUTPUT); digitalWrite(PIN_BACKLIGHT, LOW);
  ring.begin(); ring.clear(); ring.show();
  Serial.setRxBufferSize(4096);
  Serial.begin(115200);
  uint32_t t0 = millis(); while (!Serial && millis() - t0 < 1500) delay(10);
  cfg.begin("cfg", false);
  int pk = cfg.getInt("panel", 0);
  if (pk == 128 || pk == 146) { panelKind = pk; panelSrc = "nvs"; } else { panelKind = 146; panelSrc = "default (1.46 board)"; }
  Serial.printf("\nBOOT %s reset_reason=%d panel=%d (%s)\n", FW_VERSION, (int)esp_reset_reason(), panelKind, panelSrc);
  pinMode(1, OUTPUT); digitalWrite(1, HIGH);
  pinMode(2, OUTPUT); digitalWrite(2, HIGH);
  if (panelKind == 146) { pinMode(17, OUTPUT); digitalWrite(17, HIGH); }  // 1.46 reference code powers the ring via GPIO17
  pinMode(14, OUTPUT); digitalWrite(14, HIGH); delay(10); digitalWrite(14, LOW); delay(10); digitalWrite(14, HIGH); delay(120);
  gfx = panelKind == 146 ? (lgfx::LGFX_Device *)&g146 : (lgfx::LGFX_Device *)&g128;
  SW = SH = panelKind == 146 ? 360 : 240;
  gfx->init(); gfx->initDMA(); gfx->startWrite(); gfx->fillScreen(TFT_BLACK);
  touchInit();
  bool qok = Q.begin();
  // menu: the stored one from `menu load` if present, else the embedded golden "general" fixture
  bool mok = false; const char *msrc = "embedded golden fixture";
  if (qok && LittleFS.exists("/menu.json")) { File f = LittleFS.open("/menu.json"); String js = f.readString(); f.close(); mok = loadMenu(js.c_str(), menus[0]); if (mok) msrc = "/menu.json"; }
  if (!mok) { mok = loadMenu(FIXTURE_JSON, menus[0]); if (mok) msrc = "baked fixture.json"; }
  if (!mok) { JsonDocument d; if (!deserializeJson(d, GOLDEN_JSON, DeserializationOption::NestingLimit(32))) mok = loadMenuVar(d["menus"]["general"], menus[0]); msrc = "embedded golden fixture"; }
  Serial.printf("queue %s, menu %s from %s (%u home nodes, case \"%s\")\n", qok ? "ok" : "FAILED", mok ? "ok" : "FAILED", msrc, (unsigned)menus[0].home.size(), menus[0].caseLabel.c_str());
  // ---- state from flash (tools/host runs these lines) ----
  net::loadState();
  ns = nav::initial(&menus[0], TZ_MIN, (int)Q.seq(), net::restoreDone(TZ_MIN));
  // ---- end of state from flash ----

  lv_init();
  lv_tick_set_cb(millis);
  size_t bsz = SW * 40 * 2;
  uint8_t *b1 = (uint8_t *)heap_caps_malloc(bsz, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
  uint8_t *b2 = (uint8_t *)heap_caps_malloc(bsz, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
  if (!b1 || !b2) Serial.println("LVGL buffer alloc FAILED");
  lv_display_t *disp = lv_display_create(SW, SH);
  lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
  lv_display_set_flush_cb(disp, flushCb);
  lv_display_set_buffers(disp, b1, b2, bsz, LV_DISPLAY_RENDER_MODE_PARTIAL);
  uiBuild();
  curScreen = nav::screen(ns); uiRender(curScreen); lastKey = curScreen.key();
  lv_timer_handler(); lv_timer_handler();

  pinMode(PIN_ENC_A, INPUT); pinMode(PIN_ENC_B, INPUT); pinMode(PIN_SW, INPUT_PULLUP);
  encLast = ((uint8_t)digitalRead(PIN_ENC_A) << 1) | (uint8_t)digitalRead(PIN_ENC_B);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_A), encISR, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_B), encISR, CHANGE);
  evq = xQueueCreate(32, sizeof(Ev));
  xTaskCreatePinnedToCore(inputTask, "input", 3072, NULL, 2, NULL, 0);

  ledcAttach(PIN_BACKLIGHT, 5000, 8); ledcWrite(PIN_BACKLIGHT, 150);
  net::begin();
  Serial.printf("READY touchID=0x%02X queue=%d seq=%u (type help)\n", touchId, Q.length(), (unsigned)Q.seq());
}

// K1: send the knob's cursor to the gateway (coalesced to 100 ms, keep-alive 5 s off Home). Posts into net's single latest slot; never touches the queue.
static cursor::Tracker curTr;
static void cursorTick(uint32_t now) {
  std::string cid = ns.menu ? std::string(ns.menu->caseId.c_str()) : std::string();
  cursor::Cur cc = cursor::fromNav(ns);
  if (!net::cursorReady() || (cc.screen != "no_case" && !cursor::eligibleCase(cid))) { curTr.drop(); return; }   // no_case goes out with caseId null
  curTr.up();
  curTr.observe(cc);
  if (!curTr.due(now)) return;
  uint64_t sq = curTr.nextSeq((uint64_t)nowMs());   // unix ms (the welcome set the clock): keeps rising across reboots
  std::string js = cursor::buildJson(sq, cid, curTr.cur);
  if (net::cursorPost(js.c_str())) curTr.commit(now, sq);
}

void loop() {
  uint32_t now = millis();
  if (loopLast) { uint32_t gap = now - loopLast; if (gap > loopMaxGap) loopMaxGap = gap; if (gap > 200 && now - gapNoteAt > 1000) { gapNoteAt = now; Serial.printf("loop gap %u ms\n", (unsigned)gap); } }
  loopLast = now;
  serialPoll();
  touchPoll(now);
  Ev e;
  while (xQueueReceive(evq, &e, 0) == pdTRUE) if (!selfHold) handleEv(e);
  if (!selfHold) { nav::Input t; t.type = nav::Input::TICK; nav::step(ns, t, nowMs()); }
  curScreen = nav::screen(ns);
  String k = curScreen.key();
  if (k != lastKey) { lastKey = k; uiRender(curScreen); }
  net::tick();
  cursorTick(now);
  static uint32_t stAt = 0; static int stLast = -1;
  if (now - stAt > 500) { stAt = now; int up = net::linked() ? 1 : 0; if (up != stLast) { stLast = up; lv_label_set_text(uiStatus, up ? "\xEE\xAD\x92" : "\xEE\xB3\xBA"); lv_obj_set_style_text_color(uiStatus, lv_color_hex(up ? 0xFFFFFF : 0xFF4444), 0); } }
  if (circleUntil && now > circleUntil) { circleUntil = 0; lv_obj_invalidate(lv_screen_active()); }
  ledTick();
  lv_timer_handler();
  delay(3);
}
