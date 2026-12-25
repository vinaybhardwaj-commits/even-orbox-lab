// The real firmware headers on the PC, in Wi-Fi mode, with my own FreeRTOS, Wi-Fi and flash. The firmware under test comes from -I<its folder>.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <deque>
#include "menu.h"
#include "nav.h"
#include "cursor.h"
#include "queue.h"

struct RQueue { size_t depth, item; std::deque<std::string> q; };
typedef RQueue *QueueHandle_t;
typedef int *SemaphoreHandle_t;
typedef int *TaskHandle_t;
#define pdTRUE 1
#define portMAX_DELAY 0xFFFFFFFFu
#define pdMS_TO_TICKS(x) (x)
static int semDummy, taskDummy;
static inline int xSemaphoreTake(SemaphoreHandle_t, uint32_t) { return pdTRUE; }
static inline void xSemaphoreGive(SemaphoreHandle_t) {}
static inline SemaphoreHandle_t xSemaphoreCreateMutex() { return &semDummy; }
static inline QueueHandle_t xQueueCreate(size_t depth, size_t item) { return new RQueue{depth, item, {}}; }
static inline int xQueueSend(QueueHandle_t q, const void *p, uint32_t) { if (q->q.size() >= q->depth) return 0; q->q.emplace_back((const char *)p, q->item); return pdTRUE; }
static inline int xQueueReceive(QueueHandle_t q, void *p, uint32_t) { if (!q || q->q.empty()) return 0; memcpy(p, q->q.front().data(), q->item); q->q.pop_front(); return pdTRUE; }
static inline void vTaskDelay(uint32_t) {}
static inline void xTaskCreatePinnedToCore(void (*)(void *), const char *, int, void *, int, TaskHandle_t *h, int) { *h = &taskDummy; }
static inline void configTime(long, int, const char *, const char *) {}

enum arduino_event_id_t { ARDUINO_EVENT_WIFI_STA_CONNECTED, ARDUINO_EVENT_WIFI_STA_DISCONNECTED, ARDUINO_EVENT_WIFI_STA_GOT_IP, ARDUINO_EVENT_WIFI_STA_AUTHMODE_CHANGE };
struct arduino_event_info_t { struct { int channel, authmode; } wifi_sta_connected; struct { uint8_t bssid[6]; int reason, rssi; } wifi_sta_disconnected; };
enum { WIFI_STA = 1, WIFI_SCAN_RUNNING = -1, WIFI_POWER_8_5dBm = 34, WL_CONNECTED = 3 };
struct RWiFi {
  bool radio = true, joined = false;
  void onEvent(void (*)(arduino_event_id_t, arduino_event_info_t)) {}
  int status() { return radio && joined ? WL_CONNECTED : 0; }
  void mode(int) {}
  void disconnect() { joined = false; }
  void scanDelete() {}
  void scanNetworks(bool) {}
  int scanComplete() { return radio ? 1 : 0; }
  String SSID(int) { return String("theatre"); }
  int RSSI(int = 0) { return -50; }
  int channel(int) { return 1; }
  uint8_t *BSSID(int) { static uint8_t b[6] = {1, 2, 3, 4, 5, 6}; return b; }
  int encryptionType(int) { return 3; }
  void setAutoReconnect(bool) {}
  void setTxPower(int) {}
  int getTxPower() { return 34; }
  void begin(const char *, const char *, int, const uint8_t *, bool) { joined = radio; }
};
static RWiFi WiFi;

#define FW_VERSION "review"
static const int TZ_MIN = 330;
static Preferences cfg;
static Queue Q;
static Menu menus[2];
static int curMenu = 0;
static nav::State ns;
static std::vector<int> leds;   // 1 green, 2 amber, 3 red
static void ledFlash(int kind) { leds.push_back(kind); }
