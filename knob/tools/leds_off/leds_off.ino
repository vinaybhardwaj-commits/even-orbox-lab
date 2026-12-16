// CrowPanel 1.46" rotary (DHR55146D): turn off LED ring, power light and backlight.
#include <Adafruit_NeoPixel.h>
#define LED_PIN 48             // WS2812 ring
#define LED_NUM 32             // upper bound; extra frames are harmless
#define POWER_LIGHT_PIN 40
#define SCREEN_BACKLIGHT_PIN 46
#ifndef POWER_LIGHT_OFF
#define POWER_LIGHT_OFF HIGH
#endif

Adafruit_NeoPixel ring(LED_NUM, LED_PIN, NEO_GRB + NEO_KHZ800);

void allOff() {
  ring.clear();
  ring.show();
  digitalWrite(POWER_LIGHT_PIN, POWER_LIGHT_OFF);
  digitalWrite(SCREEN_BACKLIGHT_PIN, LOW);
}

void setup() {
  Serial.begin(115200);
  pinMode(POWER_LIGHT_PIN, OUTPUT);
  pinMode(SCREEN_BACKLIGHT_PIN, OUTPUT);
  ring.begin();
  allOff();
}

void loop() {
  allOff();
  Serial.println("LEDS_OFF");
  delay(5000);
}
