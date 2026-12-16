// Screen test: cycles configs every 10 s (reboots between steps). Each: solid colour, huge digit, ring flashes N times dim.
#define LGFX_USE_V1
#include <Arduino.h>
#include <LovyanGFX.hpp>
#include <Adafruit_NeoPixel.h>
#include <Preferences.h>
#include <esp_system.h>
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

static Adafruit_NeoPixel ring(32, 48, NEO_GRB + NEO_KHZ800);
// step: panel, backlight mode (0=LOW 1=HIGH 2=PWM150), gpio17 high, colour, name
struct Cfg { int panel; int bl; bool g17; uint32_t col; uint32_t fg; const char *name; };
static const Cfg C[] = {
  {128, 1, false, 0xF800, 0xFFFF, "1.28 init, BL HIGH"},
  {128, 0, false, 0x07E0, 0x0000, "1.28 init, BL LOW"},
  {146, 1, true,  0x001F, 0xFFFF, "1.46 init, BL HIGH, GPIO17 HIGH"},
  {146, 0, true,  0xFFE0, 0x0000, "1.46 init, BL LOW, GPIO17 HIGH"},
  {146, 1, false, 0xF81F, 0xFFFF, "1.46 init, BL HIGH, GPIO17 low"},
  {128, 2, false, 0x07FF, 0x0000, "1.28 init, BL PWM150 (old fw)"},
  {146, 2, true,  0xFD20, 0x0000, "1.46 init, BL PWM150, GPIO17 HIGH"},
  {128, 1, true,  0x780F, 0xFFFF, "1.28 init, BL HIGH, GPIO17 HIGH"},
};
static const int N = sizeof(C) / sizeof(C[0]);
G128 g128; G146 g146;
void setup() {
  pinMode(40, OUTPUT); digitalWrite(40, HIGH);
  Preferences p; p.begin("scr", false); int s = p.getInt("step", 0); p.putInt("step", (s + 1) % N); p.end();
  const Cfg &c = C[s]; int n = s + 1;
  Serial.begin(115200); uint32_t t0 = millis(); while (!Serial && millis() - t0 < 1500) delay(10);
  Serial.printf("\nSCREENTEST step %d/%d: %s\n", n, N, c.name);
  ring.begin(); ring.clear(); ring.show();
  pinMode(46, OUTPUT); digitalWrite(46, c.bl == 1 ? HIGH : LOW);
  pinMode(1, OUTPUT); digitalWrite(1, HIGH); pinMode(2, OUTPUT); digitalWrite(2, HIGH);
  if (c.g17) { pinMode(17, OUTPUT); digitalWrite(17, HIGH); }
  pinMode(14, OUTPUT); digitalWrite(14, HIGH); delay(10); digitalWrite(14, LOW); delay(10); digitalWrite(14, HIGH); delay(120);
  lgfx::LGFX_Device *g = c.panel == 146 ? (lgfx::LGFX_Device *)&g146 : (lgfx::LGFX_Device *)&g128;
  g->init(); g->fillScreen(c.col);
  g->setTextColor(c.fg, c.col); g->setTextDatum(lgfx::middle_center); g->setFont(&lgfx::fonts::Font8); g->setTextSize(2);
  g->drawString(String(n), g->width() / 2, g->height() / 2);
  Serial.printf("drawn %dx%d\n", (int)g->width(), (int)g->height());
  if (c.bl == 2) { ledcAttach(46, 5000, 8); ledcWrite(46, 150); }
  uint32_t start = millis();
  while (millis() - start < 10000) {
    for (int i = 0; i < n && millis() - start < 9500; i++) {
      for (int k = 0; k < 32; k++) ring.setPixelColor(k, ring.Color(12, 12, 12)); ring.show(); delay(200);
      ring.clear(); ring.show(); delay(250);
    }
    delay(1000);
  }
  ESP.restart();
}
void loop() {}
