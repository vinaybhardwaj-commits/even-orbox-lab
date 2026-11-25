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
#include "nav_tmp.h"
#include "queue.h"
#include "fixture.h"

#define FW_VERSION "knob-fw1 0.1"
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
using G146 = LGFXT<lgfx::Panel_ST77961, 360, 360, false, true>;   // 1.46" ST77961, as Elecrow RotaryScreen_1_46

static G128 g128;
static G146 g146;
static lgfx::LGFX_Device *gfx = nullptr;
static int panelKind = 128, SW = 240, SH = 240;
static const char *panelSrc = "default";

static Adafruit_NeoPixel ring(LED_MAX, PIN_LED, NEO_GRB + NEO_KHZ800);
static Preferences cfg;
static Queue Q;
static Menu menu;
static Nav nav;
static QueueHandle_t evq;
static uint32_t ledOffAt = 0;
static volatile bool selfHold = false;

// ---- input counters (proof of the input path) ----
static volatile uint32_t cEdges = 0, cCw = 0, cCcw = 0, cPress = 0, cHold = 0, cTap = 0;
static volatile int32_t detentTotal = 0;

enum EvType : uint8_t { EV_TURN, EV_PRESS, EV_HOLD, EV_TAP };
struct Ev { uint8_t type; int16_t a, b; };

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

static void pushEv(uint8_t t, int a = 0, int b = 0) {
  Ev e{t, (int16_t)a, (int16_t)b};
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

// ---- touch (CST816D @0x15, polled in the main loop) ----
static uint8_t touchId = 0;
static bool touchRead(uint16_t &x, uint16_t &y) {
  uint8_t b[6];
  Wire.beginTransmission(0x15); Wire.write(0x01);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(0x15, 6) != 6) return false;
  for (int i = 0; i < 6; i++) b[i] = Wire.read();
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
static void touchPoll(uint32_t now);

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

// ---- UI (LVGL 9, round layout) ----
static lv_obj_t *uiRing, *uiTitle, *uiHint, *uiBig, *uiSub, *uiRow[5], *uiRowL[5];
static const lv_font_t *fRow, *fSmall, *fBig;
static int rowTop[5], rowH;
static View curView;
static String lastKey;

static void flushCb(lv_display_t *d, const lv_area_t *a, uint8_t *px) {
  if (gfx->getStartCount() > 0) gfx->endWrite();
  gfx->pushImageDMA(a->x1, a->y1, a->x2 - a->x1 + 1, a->y2 - a->y1 + 1, (lgfx::rgb565_t *)px);
  gfx->waitDMA();
  lv_display_flush_ready(d);
}

static void uiBuild() {
  bool big = SW > 300;
  fRow = big ? &lv_font_montserrat_20 : &lv_font_montserrat_16;
  fSmall = big ? &lv_font_montserrat_16 : &lv_font_montserrat_14;
  fBig = &lv_font_montserrat_20;
  lv_obj_t *s = lv_screen_active();
  lv_obj_set_style_bg_color(s, lv_color_black(), 0);
  lv_obj_remove_flag(s, LV_OBJ_FLAG_SCROLLABLE);
  float R = SW / 2.0f;
  rowH = SH * 0.115f;
  uiRing = lv_obj_create(s);
  lv_obj_set_size(uiRing, SW, SH); lv_obj_set_pos(uiRing, 0, 0);
  lv_obj_set_style_radius(uiRing, LV_RADIUS_CIRCLE, 0); lv_obj_set_style_bg_opa(uiRing, LV_OPA_TRANSP, 0);
  lv_obj_set_style_border_width(uiRing, 6, 0); lv_obj_set_style_border_opa(uiRing, LV_OPA_TRANSP, 0);
  lv_obj_remove_flag(uiRing, LV_OBJ_FLAG_SCROLLABLE); lv_obj_remove_flag(uiRing, LV_OBJ_FLAG_CLICKABLE);
  uiTitle = lv_label_create(s);
  lv_obj_set_width(uiTitle, SW * 0.55f); lv_label_set_long_mode(uiTitle, LV_LABEL_LONG_DOT);
  lv_obj_set_style_text_align(uiTitle, LV_TEXT_ALIGN_CENTER, 0);
  lv_obj_set_style_text_font(uiTitle, fSmall, 0); lv_obj_set_style_text_color(uiTitle, lv_color_hex(0x9AA0A6), 0);
  lv_obj_align(uiTitle, LV_ALIGN_TOP_MID, 0, SH * 0.09f);
  uiHint = lv_label_create(s);
  lv_obj_set_width(uiHint, SW * 0.6f); lv_label_set_long_mode(uiHint, LV_LABEL_LONG_DOT);
  lv_obj_set_style_text_align(uiHint, LV_TEXT_ALIGN_CENTER, 0);
  lv_obj_set_style_text_font(uiHint, fSmall, 0); lv_obj_set_style_text_color(uiHint, lv_color_hex(0x9AA0A6), 0);
  lv_obj_align(uiHint, LV_ALIGN_BOTTOM_MID, 0, -(int)(SH * 0.09f));
  for (int k = 0; k < 5; k++) {
    int dy = (k - 2) * rowH;
    float edge = abs(dy) + rowH / 2.0f;
    int w = (int)(2 * sqrtf(R * R - edge * edge)) - 12;
    uiRow[k] = lv_obj_create(s);
    lv_obj_set_size(uiRow[k], w, rowH - 3); lv_obj_set_pos(uiRow[k], (SW - w) / 2, SH / 2 + dy - rowH / 2 + 1);
    lv_obj_set_style_radius(uiRow[k], rowH / 2, 0); lv_obj_set_style_border_width(uiRow[k], 0, 0);
    lv_obj_set_style_pad_all(uiRow[k], 0, 0);
    lv_obj_remove_flag(uiRow[k], LV_OBJ_FLAG_SCROLLABLE); lv_obj_remove_flag(uiRow[k], LV_OBJ_FLAG_CLICKABLE);
    uiRowL[k] = lv_label_create(uiRow[k]);
    lv_obj_set_width(uiRowL[k], w - 14); lv_label_set_long_mode(uiRowL[k], LV_LABEL_LONG_DOT);
    lv_obj_set_style_text_align(uiRowL[k], LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_set_style_text_font(uiRowL[k], fRow, 0);
    lv_obj_center(uiRowL[k]);
    rowTop[k] = SH / 2 + dy - rowH / 2;
  }
  uiBig = lv_label_create(s);
  lv_obj_set_width(uiBig, SW * 0.7f); lv_label_set_long_mode(uiBig, LV_LABEL_LONG_WRAP);
  lv_obj_set_style_text_align(uiBig, LV_TEXT_ALIGN_CENTER, 0);
  lv_obj_set_style_text_font(uiBig, fBig, 0); lv_obj_set_style_text_color(uiBig, lv_color_white(), 0);
  lv_obj_align(uiBig, LV_ALIGN_CENTER, 0, -(int)(SH * 0.06f));
  uiSub = lv_label_create(s);
  lv_obj_set_width(uiSub, SW * 0.6f); lv_label_set_long_mode(uiSub, LV_LABEL_LONG_WRAP);
  lv_obj_set_style_text_align(uiSub, LV_TEXT_ALIGN_CENTER, 0);
  lv_obj_set_style_text_font(uiSub, fSmall, 0); lv_obj_set_style_text_color(uiSub, lv_color_hex(0xBBBBBB), 0);
  lv_obj_align(uiSub, LV_ALIGN_CENTER, 0, SH * 0.14f);
}

static void uiRender(const View &v) {
  lv_label_set_text(uiTitle, v.title.c_str());
  lv_label_set_text(uiHint, v.hint.c_str());
  uint32_t fbc = v.fb == 1 ? 0x00C853 : v.fb == 2 ? 0xFFB300 : v.fb == 3 ? 0xFF1744 : 0;
  lv_obj_set_style_border_color(uiRing, lv_color_hex(fbc), 0);
  lv_obj_set_style_border_opa(uiRing, v.fb ? LV_OPA_COVER : LV_OPA_TRANSP, 0);
  for (int k = 0; k < 5; k++) {
    bool show = !v.bigMode && k < v.rows;
    if (show) lv_obj_remove_flag(uiRow[k], LV_OBJ_FLAG_HIDDEN); else lv_obj_add_flag(uiRow[k], LV_OBJ_FLAG_HIDDEN);
    if (!show) continue;
    bool sel = k == v.sel;
    lv_obj_set_style_bg_color(uiRow[k], lv_color_hex(sel ? 0x1E6BFF : 0x1C1C1C), 0);
    lv_obj_set_style_text_color(uiRowL[k], lv_color_hex(sel ? 0xFFFFFF : 0xB0B0B0), 0);
    lv_label_set_text(uiRowL[k], v.text[k].c_str());
  }
  if (v.bigMode) { lv_obj_remove_flag(uiBig, LV_OBJ_FLAG_HIDDEN); lv_obj_remove_flag(uiSub, LV_OBJ_FLAG_HIDDEN); }
  else { lv_obj_add_flag(uiBig, LV_OBJ_FLAG_HIDDEN); lv_obj_add_flag(uiSub, LV_OBJ_FLAG_HIDDEN); }
  lv_label_set_text(uiBig, v.big.c_str());
  lv_label_set_text(uiSub, v.sub.c_str());
}

static int rowAtPoint(int x, int y) {
  (void)x;
  for (int k = 0; k < curView.rows && !curView.bigMode; k++)
    if (y >= rowTop[k] && y < rowTop[k] + rowH) return k;
  return -1;
}

// ---- input -> nav ----
static void applyEffect(const Effect &ef) {
  if (ef.kind == 1) {
    uint32_t s = Q.bump();
    bool ok = Q.push(s, menu.caseId, ef.body, ef.line, ef.off, millis());
    nav.onStored(ok, s, ef.line, millis());
    ledFlash(ok ? 2 : 3);
    Serial.printf("STORE seq=%u ok=%d off=%d line=\"%s\" body=%s\n", (unsigned)s, ok, ef.off, ef.line.c_str(), ef.body.c_str());
  } else if (ef.kind == 2) {
    bool ok = Q.remove(ef.seq);
    Serial.printf("UNDO seq=%u removed=%d\n", (unsigned)ef.seq, ok);
  }
}
static void handleEv(const Ev &e) {
  Effect ef;
  uint32_t now = millis();
  switch (e.type) {
    case EV_TURN: ef = nav.step(IN_TURN, e.a, now); break;
    case EV_PRESS: ef = nav.step(IN_PRESS, 0, now); break;
    case EV_HOLD: ef = nav.step(IN_HOLD, 0, now); break;
    case EV_TAP: {
      View v; nav.view(v);
      int k = -1;
      for (int i = 0; i < v.rows; i++) if (e.b >= rowTop[i] && e.b < rowTop[i] + rowH) k = i;
      int absIdx = (k >= 0 && !v.bigMode) ? v.abs[k] : -1;
      ef = nav.step(IN_TAP, absIdx, now);
      break;
    }
  }
  applyEffect(ef);
}

static void touchPoll(uint32_t now) {
  static uint32_t lastPoll = 0, t0 = 0;
  static bool down = false;
  static uint16_t x0, y0, lx, ly;
  if (now - lastPoll < 15) return;
  lastPoll = now;
  uint16_t x, y;
  bool t = touchRead(x, y);
  if (t && !down) { down = true; t0 = now; x0 = lx = x; y0 = ly = y; }
  else if (t) { lx = x; ly = y; }
  else if (!t && down) {
    down = false;
    int dist = abs((int)lx - (int)x0) + abs((int)ly - (int)y0);
    if (now - t0 < 600 && dist < 30) { cTap++; pushEv(EV_TAP, x0, y0); }
  }
}

// ---- serial config + commands (secrets are never echoed) ----
static String caBuf;
static bool caMode = false;

static bool nameOk(const String &s) {
  if (s.length() < 1 || s.length() > 16) return false;
  for (size_t i = 0; i < s.length(); i++) { char c = s[i]; if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) return false; }
  return true;
}
static const char *cfgKey(const String &k) {
  if (k == "ssid") return "ssid"; if (k == "pass") return "pass"; if (k == "gw") return "gw";
  if (k == "ca") return "ca"; if (k == "name") return "name"; if (k == "token") return "token";
  return nullptr;
}
static void wifiStatus() {
  wl_status_t s = WiFi.status();
  if (s == WL_CONNECTED) Serial.printf("wifi: connected ip=%s rssi=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  else Serial.printf("wifi: not connected (status=%d)\n", (int)s);
}
static void wifiConnect(bool wait) {
  if (!cfg.isKey("ssid")) { Serial.println("wifi: ssid unset"); return; }
  WiFi.mode(WIFI_STA);
  String ss = cfg.getString("ssid"), pw = cfg.getString("pass");
  WiFi.begin(ss.c_str(), pw.c_str());
  if (!wait) return;
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) delay(200);
  wifiStatus();
}
static void printCfg() {
  const char *keys[] = {"ssid", "pass", "gw", "ca", "name", "token"};
  for (auto k : keys) Serial.printf("cfg %s: %s\n", k, cfg.isKey(k) ? "set" : "unset");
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
  (void)x; (void)y;
}
static void printView() {
  View v; nav.view(v);
  Serial.printf("VIEW title=\"%s\" hint=\"%s\" fb=%d\n", v.title.c_str(), v.hint.c_str(), v.fb);
  if (v.bigMode) Serial.printf("  big=\"%s\" sub=\"%s\"\n", v.big.c_str(), v.sub.c_str());
  for (int k = 0; k < v.rows; k++) Serial.printf("  %c [%d] %s\n", k == v.sel ? '>' : ' ', v.abs[k], v.text[k].c_str());
}

static void runCmd(String line) {
  line.trim();
  if (!line.length()) return;
  int sp = line.indexOf(' ');
  String c = sp < 0 ? line : line.substring(0, sp);
  String rest = sp < 0 ? "" : line.substring(sp + 1);
  if (c == "help") {
    Serial.println("cmds: help | selftest [enc] | cfg | set <ssid|pass|gw|name|token> <v> | set ca (then lines, end with '.') | unset <key> | panel <128|146|auto>");
    Serial.println("      wifi | status | sim turn <+1|-1> | sim press | sim hold | sim tap <item> | view | q len|list|add|ack <seq>|clear | led <green|amber|red> | reset");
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
    if (k == "name" && !nameOk(v)) { Serial.println("set name: 1-16 chars of [a-z0-9-]"); return; }
    if (k == "gw" && !(v.startsWith("wss://") || v.startsWith("ws://"))) { Serial.println("set gw: must start with wss:// or ws://"); return; }
    cfg.putString(key, v);
    Serial.printf("%s set\n", key);
  } else if (c == "unset") {
    const char *key = cfgKey(rest);
    if (!key) { Serial.println("unset: unknown key"); return; }
    cfg.remove(key); Serial.printf("%s unset\n", key);
  } else if (c == "panel") {
    if (rest == "128" || rest == "146") { cfg.putInt("panel", rest.toInt()); Serial.println("panel set, restarting"); delay(150); ESP.restart(); }
    else if (rest == "auto") { cfg.remove("panel"); Serial.println("panel auto, restarting"); delay(150); ESP.restart(); }
    else Serial.println("panel: 128|146|auto");
  } else if (c == "wifi") wifiConnect(true);
  else if (c == "sim") {
    if (rest.startsWith("turn")) pushEv(EV_TURN, rest.indexOf('-') >= 0 ? -1 : 1);
    else if (rest == "press") pushEv(EV_PRESS);
    else if (rest == "hold") pushEv(EV_HOLD);
    else if (rest.startsWith("tap")) {
      int item = rest.substring(3).toInt();
      View v; nav.view(v);
      int y = -1;
      for (int k = 0; k < v.rows; k++) if (v.abs[k] == item) y = rowTop[k] + rowH / 2;
      pushEv(EV_TAP, SW / 2, y);
    } else Serial.println("sim: turn <+1|-1> | press | hold | tap <item>");
    delay(60);
    printView();
  } else if (c == "view") printView();
  else if (c == "q") {
    if (rest == "len") Serial.printf("queue len=%d seq=%u\n", Q.length(), (unsigned)Q.seq());
    else if (rest == "list") { Serial.printf("queue len=%d seq=%u\n", Q.length(), (unsigned)Q.seq()); Q.list(Serial); }
    else if (rest == "add") {
      uint32_t s = Q.bump();
      bool ok = Q.push(s, menu.caseId, "{\"entry\":{\"group\":\"test\"}}", "Test entry", 0, millis());
      Serial.printf("q add seq=%u ok=%d\n", (unsigned)s, ok);
    } else if (rest.startsWith("ack")) { uint32_t s = rest.substring(3).toInt(); Serial.printf("q ack seq=%u removed=%d\n", (unsigned)s, Q.remove(s)); }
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
  if (pk == 128 || pk == 146) { panelKind = pk; panelSrc = "nvs"; } else { panelKind = 128; panelSrc = "default (box label 1.28)"; }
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
  bool mok = loadMenu(FIXTURE_JSON, menu);
  Serial.printf("queue %s, menu %s (%u home nodes, case \"%s\")\n", qok ? "ok" : "FAILED", mok ? "ok" : "FAILED", (unsigned)menu.home.size(), menu.caseLabel.c_str());
  nav.init(&menu);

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
  nav.view(curView); uiRender(curView); lastKey = curView.key();
  lv_timer_handler(); lv_timer_handler();

  pinMode(PIN_ENC_A, INPUT); pinMode(PIN_ENC_B, INPUT); pinMode(PIN_SW, INPUT_PULLUP);
  encLast = ((uint8_t)digitalRead(PIN_ENC_A) << 1) | (uint8_t)digitalRead(PIN_ENC_B);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_A), encISR, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_B), encISR, CHANGE);
  evq = xQueueCreate(32, sizeof(Ev));
  xTaskCreatePinnedToCore(inputTask, "input", 3072, NULL, 2, NULL, 0);

  ledcAttach(PIN_BACKLIGHT, 5000, 8); ledcWrite(PIN_BACKLIGHT, 150);
  if (cfg.isKey("ssid")) wifiConnect(false);
  Serial.printf("READY touchID=0x%02X queue=%d seq=%u (type help)\n", touchId, Q.length(), (unsigned)Q.seq());
}

void loop() {
  uint32_t now = millis();
  serialPoll();
  touchPoll(now);
  Ev e;
  while (xQueueReceive(evq, &e, 0) == pdTRUE) if (!selfHold) handleEv(e);
  if (!selfHold) nav.step(IN_TICK, 0, now);
  nav.view(curView);
  String k = curView.key();
  if (k != lastKey) { lastKey = k; uiRender(curView); }
  ledTick();
  lv_timer_handler();
  delay(3);
}
