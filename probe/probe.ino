// Panel probe: prints I2C scan, touch chip ID, display ID reads, draws a test pattern.
// Serial commands: k128 | k146 (select panel init, stored in NVS, restarts), p (re-print)
#define LGFX_USE_V1
#include <LovyanGFX.hpp>
#include <Wire.h>
#include <Preferences.h>

template <class PANEL, int W, int H, bool INV, bool RGB>
class LGFXT : public lgfx::LGFX_Device {
  PANEL _p; lgfx::Bus_SPI _b;
public:
  LGFXT() {
    { auto c = _b.config(); c.spi_host = SPI2_HOST; c.spi_mode = 0; c.freq_write = 40000000; c.freq_read = 8000000;
      c.spi_3wire = true; c.use_lock = true; c.dma_channel = SPI_DMA_CH_AUTO;
      c.pin_sclk = 10; c.pin_mosi = 11; c.pin_miso = -1; c.pin_dc = 3; _b.config(c); _p.setBus(&_b); }
    { auto c = _p.config(); c.pin_cs = 9; c.pin_rst = 14; c.pin_busy = -1; c.memory_width = W; c.memory_height = H;
      c.panel_width = W; c.panel_height = H; c.offset_x = 0; c.offset_y = 0; c.offset_rotation = 0;
      c.dummy_read_pixel = 8; c.dummy_read_bits = 1; c.readable = true; c.invert = INV; c.rgb_order = RGB;
      c.dlen_16bit = false; c.bus_shared = false; _p.config(c); }
    setPanel(&_p);
  }
};
using G128 = LGFXT<lgfx::Panel_GC9A01, 240, 240, true, false>;
using G146 = LGFXT<lgfx::Panel_ST77961, 360, 360, false, true>;

Preferences prefs;
int kind = 128;
lgfx::LGFX_Device *gfx = nullptr;

uint8_t rd(uint8_t addr, uint8_t reg, int &ok) {
  Wire.beginTransmission(addr); Wire.write(reg);
  if (Wire.endTransmission(false) != 0) { ok = 0; return 0; }
  if (Wire.requestFrom((int)addr, 1) != 1) { ok = 0; return 0; }
  ok = 1; return Wire.read();
}

void touchProbe() {
  Wire.setPins(6, 7); Wire.begin(); Wire.setClock(100000);
  pinMode(13, OUTPUT); digitalWrite(13, LOW); delay(10); digitalWrite(13, HIGH); delay(300);
  Serial.print("I2C scan SDA6/SCL7:");
  int n = 0;
  for (uint8_t a = 1; a < 127; a++) { Wire.beginTransmission(a); if (Wire.endTransmission() == 0) { Serial.printf(" 0x%02X", a); n++; } }
  Serial.printf(" (%d found)\n", n);
  int ok;
  uint8_t id = rd(0x15, 0xA7, ok);
  Serial.printf("touch@0x15 chipID(0xA7)=0x%02X ok=%d (CST816S=B4 CST816T=B5 CST816D=B6)\n", id, ok);
  Serial.printf("touch projID(0xA8)=0x%02X fw(0xA9)=0x%02X\n", rd(0x15, 0xA8, ok), rd(0x15, 0xA9, ok));
}

void dispProbe() {
  Serial.printf("display kind selected: %d\n", kind);
  uint32_t v;
  v = gfx->getPanel()->readCommand(0x04, 0, 4); Serial.printf("RDDID(04)=0x%08X\n", v);
  v = gfx->getPanel()->readCommand(0xDA, 0, 1); Serial.printf("RDID1(DA)=0x%02X\n", v);
  v = gfx->getPanel()->readCommand(0xDB, 0, 1); Serial.printf("RDID2(DB)=0x%02X\n", v);
  v = gfx->getPanel()->readCommand(0xDC, 0, 1); Serial.printf("RDID3(DC)=0x%02X\n", v);
  v = gfx->getPanel()->readCommand(0x09, 0, 4); Serial.printf("RDDST(09)=0x%08X\n", v);
  v = gfx->getPanel()->readCommand(0x0C, 0, 1); Serial.printf("RDPIXFMT(0C)=0x%02X\n", v);
  v = gfx->getPanel()->readCommand(0xA1, 0, 5); Serial.printf("RDID(A1)=0x%08X\n", v);
}

void pattern() {
  int w = gfx->width(), h = gfx->height();
  gfx->fillScreen(TFT_BLACK);
  // quadrant colours + rings at r=120 and r=180 + corner squares + centre label
  gfx->fillRect(0, 0, w / 2, h / 2, TFT_RED);
  gfx->fillRect(w / 2, 0, w / 2, h / 2, TFT_GREEN);
  gfx->fillRect(0, h / 2, w / 2, h / 2, TFT_BLUE);
  gfx->fillRect(w / 2, h / 2, w / 2, h / 2, TFT_YELLOW);
  gfx->drawCircle(w / 2, h / 2, 118, TFT_BLACK);
  gfx->drawCircle(w / 2, h / 2, 119, TFT_BLACK);
  gfx->drawCircle(w / 2, h / 2, 178, TFT_WHITE);
  gfx->drawCircle(w / 2, h / 2, 179, TFT_WHITE);
  gfx->fillCircle(w / 2, h / 2, 60, TFT_BLACK);
  gfx->setTextColor(TFT_WHITE, TFT_BLACK);
  gfx->setTextDatum(textdatum_t::middle_center);
  gfx->setTextSize(3);
  gfx->drawString(kind == 128 ? "INIT 128" : "INIT 146", w / 2, h / 2 - 14);
  gfx->setTextSize(2);
  gfx->drawString(kind == 128 ? "240" : "360", w / 2, h / 2 + 18);
}

void rbTest() {
  int pts[][2] = {{10,10},{120,120},{230,230},{239,239},{250,250},{300,300},{350,350}};
  for (auto &pt : pts) {
    uint16_t c = gfx->color565((pt[0] * 3) & 255, (pt[1] * 5) & 255, 0x80);
    gfx->drawPixel(pt[0], pt[1], c);
  }
  gfx->endWrite();
  for (auto &pt : pts) {
    uint16_t want = gfx->color565((pt[0] * 3) & 255, (pt[1] * 5) & 255, 0x80);
    uint16_t got = gfx->readPixel(pt[0], pt[1]);
    Serial.printf("px(%d,%d) want=%04X got=%04X %s\n", pt[0], pt[1], want, got, want == got ? "MATCH" : "diff");
  }
  gfx->startWrite();
}

void setup() {
  Serial.begin(115200);
  uint32_t t0 = millis(); while (!Serial && millis() - t0 < 2000) delay(10);
  pinMode(40, OUTPUT); digitalWrite(40, HIGH);
  pinMode(1, OUTPUT); digitalWrite(1, HIGH);
  pinMode(2, OUTPUT); digitalWrite(2, HIGH);
  pinMode(14, OUTPUT); digitalWrite(14, HIGH); delay(10); digitalWrite(14, LOW); delay(10); digitalWrite(14, HIGH); delay(120);
  prefs.begin("probe", false); kind = prefs.getInt("kind", 128);
  Serial.printf("\nPROBE boot, kind=%d\n", kind);
  touchProbe();
  if (kind == 128) gfx = new G128(); else gfx = new G146();
  gfx->init();
  dispProbe();
  gfx->fillScreen(TFT_BLACK);
  rbTest();
  pattern();
  pinMode(46, OUTPUT); digitalWrite(46, HIGH);
  Serial.println("PROBE ready");
}

void loop() {
  static String s;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      s.trim();
      if (s == "k128") { prefs.putInt("kind", 128); Serial.println("restart k128"); delay(100); ESP.restart(); }
      else if (s == "k146") { prefs.putInt("kind", 146); Serial.println("restart k146"); delay(100); ESP.restart(); }
      else if (s == "p") { touchProbe(); dispProbe(); }
      else if (s == "rb") { gfx->fillScreen(TFT_BLACK); rbTest(); }
      s = "";
    } else s += c;
  }
  delay(5);
}
